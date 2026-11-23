import { NextRequest, NextResponse } from 'next/server'
import { formSchema } from '@/lib/validation'
import {
  findOrCreateClient,
  appendOrder,
  validateCertificate,
  redeemCertificate,
  getIndividualPrices,
  savePendingOrder,
} from '@/lib/google-sheets'
import { resolveIndividualPrice } from '@/lib/pricing'
import { createInvoice, encodePendingRef } from '@/lib/wayforpay'
import { getStudio, getSpreadsheetId } from '@/lib/studios'
import { z } from 'zod'
import { sendBookingConfirmation, parseMkDatetime, safeSend } from '@/lib/client-mail'

// Передоплата для індивідуального МК — фіксована
const INDIVIDUAL_PREPAYMENT = 700

const bodySchema = formSchema.extend({
  email:           z.string().email('Некоректний email').max(100),
  studio:          z.string().min(1),
  date:            z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Некоректна дата'),
  time:            z.string().regex(/^\d{1,2}:\d{2}$/, 'Некоректний час'),
  // totalPrice клієнта НЕ використовується — рахується на сервері
  totalPrice:      z.number().positive().optional(),
  certificateCode: z.string().max(40).optional(),
  skipPayment:     z.boolean().optional(), // тільки для dev-тестування
})

export async function POST(req: NextRequest) {
  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Некоректний запит' }, { status: 400 })
  }

  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Помилка валідації', fields: parsed.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  const { name, surname, phone, instagram, email, peopleCount,
          studio: studioId, date, time, certificateCode,
          skipPayment } = parsed.data

  const studio = getStudio(studioId)
  if (!studio) return NextResponse.json({ error: 'Невідома студія' }, { status: 400 })

  const spreadsheetId = getSpreadsheetId(studioId)
  const mkDatetime     = `${date} ${time}`

  // ── Ціна рахується на сервері з таблиці Prices (НЕ довіряємо клієнту) ──────
  let totalPrice: number
  try {
    const prices = await getIndividualPrices(spreadsheetId)
    const resolved = resolveIndividualPrice(prices, peopleCount, date)
    if (resolved === null) {
      return NextResponse.json(
        { error: 'Невідома кількість учасників для індивідуального МК' },
        { status: 400 }
      )
    }
    totalPrice = resolved
  } catch (err) {
    console.error('[register-individual] ❌ price lookup:', err)
    return NextResponse.json({ error: 'Помилка розрахунку ціни. Спробуйте ще раз.' }, { status: 500 })
  }

  // ─── Оплата сертифікатом ───────────────────────────────────────────────────
  if (certificateCode) {
    let certResult: Awaited<ReturnType<typeof validateCertificate>>
    try {
      // Перевіряємо тип 'individual' у полі MK Type
      certResult = await validateCertificate(certificateCode.trim(), spreadsheetId, 'individual')
    } catch (err) {
      console.error('[register-individual] ❌ validateCertificate:', err)
      return NextResponse.json({ error: 'Помилка перевірки сертифікату. Спробуйте ще раз.' }, { status: 500 })
    }

    if (!certResult.valid) {
      return NextResponse.json({ error: certResult.reason }, { status: 400 })
    }

    if (certResult.info.peopleCount < peopleCount) {
      return NextResponse.json(
        { error: `Сертифікат розрахований на ${certResult.info.peopleCount} учасн., а ви вказали ${peopleCount}` },
        { status: 400 }
      )
    }

    // Сертифікат покриває все — записуємо одразу
    try {
      const clientFullName = await findOrCreateClient(name, surname, phone, instagram, spreadsheetId, email)
      await appendOrder({
        clientFullName,
        mkDatetime,
        peopleCount,
        orderReference: certificateCode.trim(),
        status: 'certificate',
        totalAmount: totalPrice,
        mkType: 'individual',
      }, spreadsheetId)
      await redeemCertificate(certResult.info.rowIndex, spreadsheetId)

      const when = parseMkDatetime(mkDatetime)
      if (when) {
        await safeSend('підтвердження запису', () => sendBookingConfirmation({
          studioId,
          to: email,
          clientFullName,
          mkDate: when.date,
          mkTime: when.time,
          peopleCount,
          paid: 0,
          certificateCode: certificateCode.trim(),
        }))
      }
    } catch (err) {
      console.error('[register-individual] ❌ certificate save:', err)
      return NextResponse.json({ error: 'Помилка збереження. Спробуйте ще раз.' }, { status: 500 })
    }

    return NextResponse.json({ success: true })
  }

  // ─── Тест-режим (тільки localhost / NODE_ENV=development) ────────────────
  if (skipPayment && process.env.NODE_ENV === 'development') {
    try {
      const clientFullName = await findOrCreateClient(name, surname, phone, instagram, spreadsheetId, email)
      const rowIndex = await appendOrder({
        clientFullName,
        mkDatetime,
        peopleCount,
        orderReference: `test_${Date.now()}`,
        status: 'booked',
        totalAmount: totalPrice,
        mkType: 'individual',
      }, spreadsheetId)
      console.log(`[register-individual] ✅ TEST записано рядок ${rowIndex}`)
    } catch (err) {
      console.error('[register-individual] ❌ TEST save:', err)
      return NextResponse.json({ error: 'Помилка збереження. Спробуйте ще раз.' }, { status: 500 })
    }
    return NextResponse.json({ success: true })
  }

  // ─── Оплата карткою — 700 грн передоплата ─────────────────────────────────
  // Контакт зберігаємо ще до оплати: пошти в «Clients» мало, і навіть
  // незавершена спроба лишає адресу, якою потім можна написати людині.
  try {
    await findOrCreateClient(name, surname, phone, instagram, spreadsheetId, email)
  } catch (err) {
    console.warn('[register-individual] не вдалось зберегти контакт:', err)
  }

  try {
    const baseUrl   = process.env.NEXT_PUBLIC_BASE_URL!
    const description = `Індивідуальний МК · ${date} о ${time} · ${peopleCount} учасн.`

    // Номер замовлення — короткий унікальний id, самі дані лежать у «Pending
    // Orders». Раніше номер складався з даних клієнта, тож повторна спроба з
    // тими самими даними давала той самий номер, а WayForPay його вже не
    // приймає: після відмови картки людина не могла записатись узагалі.
    const id = await savePendingOrder({
      kind: 'individual',
      studio: studioId,
      name, surname, phone, instagram: instagram ?? '', email,
      peopleCount, mkDatetime, totalPrice,
    }, spreadsheetId)

    const { invoiceUrl } = await createInvoice({
      orderReference: encodePendingRef(studioId, id),
      description,
      amount: INDIVIDUAL_PREPAYMENT,
      returnUrl: `${baseUrl}/api/payment/return?studio=${studioId}`,
    })
    return NextResponse.json({ paymentUrl: invoiceUrl })
  } catch (err) {
    console.error('[register-individual] ❌ WayForPay:', err)
    return NextResponse.json(
      { error: 'Не вдалось створити посилання на оплату. Спробуйте ще раз.' },
      { status: 500 }
    )
  }
}
