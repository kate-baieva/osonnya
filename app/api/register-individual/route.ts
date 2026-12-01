import { NextRequest, NextResponse } from 'next/server'
import { formSchema } from '@/lib/validation'
import {
  findOrCreateClient,
  appendOrder,
  validateCertificate,
  redeemCertificate,
  getIndividualPrices,
  resolvePartyPrice,
} from '@/lib/google-sheets'
import { resolveIndividualPrice } from '@/lib/pricing'
import {
  PARTY_MIN_CHILDREN, PARTY_MAX_CHILDREN, isPartyChildrenCount, partyComment,
} from '@/lib/mk-party'
import { createInvoice, encodeOrderData } from '@/lib/wayforpay'
import { getStudio, getSpreadsheetId } from '@/lib/studios'
import { z } from 'zod'
import { sendBookingConfirmation, parseMkDatetime, safeSend } from '@/lib/client-mail'

// Передоплата для індивідуального МК — фіксована
const INDIVIDUAL_PREPAYMENT = 700

const bodySchema = formSchema.extend({
  email:           z.string().email('Некоректний email').max(100),
  studio:          z.string().min(1),
  // Формат приходить із посилання, яке виписала адмінка
  format:          z.enum(['mk', 'party']).default('mk'),
  // Додаткову годину святкування людина обирає сама на сторінці оплати
  extraHour:       z.boolean().optional(),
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
          format, skipPayment } = parsed.data

  const isParty = format === 'party'
  const extraHour = isParty && parsed.data.extraHour === true

  if (isParty && !isPartyChildrenCount(peopleCount)) {
    return NextResponse.json(
      { error: `Дитяче свято — від ${PARTY_MIN_CHILDREN} до ${PARTY_MAX_CHILDREN} дітей` },
      { status: 400 },
    )
  }

  // Сертифіката й промокоду на свято немає: відсоток від суми, яка залежить
  // від кількості дітей і додаткової години, дає сюрпризи обом сторонам.
  if (isParty && certificateCode) {
    return NextResponse.json(
      { error: 'Сертифікат на дитяче свято не діє' },
      { status: 400 },
    )
  }

  const studio = getStudio(studioId)
  if (!studio) return NextResponse.json({ error: 'Невідома студія' }, { status: 400 })

  const spreadsheetId = getSpreadsheetId(studioId)
  const mkDatetime     = `${date} ${time}`

  // ── Ціна рахується на сервері з таблиці Prices (НЕ довіряємо клієнту) ──────
  let totalPrice: number
  try {
    const resolved = isParty
      ? await resolvePartyPrice(peopleCount, extraHour, date, spreadsheetId)
      : resolveIndividualPrice(await getIndividualPrices(spreadsheetId), peopleCount, date)
    if (resolved === null) {
      return NextResponse.json(
        { error: isParty
          ? 'Вартість свята на таку кількість дітей не налаштована. Напишіть нам, будь ласка, в дірект.'
          : 'Невідома кількість учасників для індивідуального МК' },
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
      const reference = `test_${Date.now()}`
      const rowIndex = await appendOrder({
        clientFullName,
        mkDatetime,
        peopleCount,
        orderReference: isParty ? partyComment(peopleCount, extraHour, reference) : reference,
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
  // Контакт зберігаємо одразу: email не влазить у номер замовлення WayForPay
  // (там ліміт 255 символів), а вебхук потім знайде цей самий запис за
  // іменем, прізвищем і телефоном і не створить дубль.
  try {
    await findOrCreateClient(name, surname, phone, instagram, spreadsheetId, email)
  } catch (err) {
    console.warn('[register-individual] не вдалось зберегти контакт:', err)
  }

  const orderReference = encodeOrderData({
    n: name, s: surname, p: phone, i: instagram ?? '',
    c: peopleCount,
    d: mkDatetime,
    st: 'booked',
    studio: studioId,
    // Свято для таблиці — теж individual, але позначку про нього й про
    // додаткову годину має отримати майстриня, тож тип їде окремо
    tp: isParty ? 'party' : 'individual',
    amt: totalPrice,
    ...(extraHour ? { eh: 1 as const } : {}),
  })

  try {
    const baseUrl   = process.env.NEXT_PUBLIC_BASE_URL!
    const description = isParty
      ? `Дитяче свято · ${date} о ${time} · ${peopleCount} дітей${extraHour ? ' · +година' : ''}`
      : `Індивідуальний МК · ${date} о ${time} · ${peopleCount} учасн.`
    const { invoiceUrl } = await createInvoice({
      orderReference,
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
