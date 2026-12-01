import { NextRequest, NextResponse } from 'next/server'
import { formSchema } from '@/lib/validation'
import {
  getSlotById,
  findOrCreateClient,
  appendOrder,
  validateCertificate,
  redeemCertificate,
  savePendingOrder,
  validatePromo,
} from '@/lib/google-sheets'
import {
  createInvoice,
  encodePendingRef,
} from '@/lib/wayforpay'
import { resolvePairPrice } from '@/lib/google-sheets'
import { getStudio, getSpreadsheetId } from '@/lib/studios'
import { sendBookingConfirmation, parseMkDatetime, safeSend } from '@/lib/client-mail'
import {
  PAIR_AGE_FROM, PAIR_AGE_TO, PAIR_SEATS, isPairPieces, pairPiecesLabel,
} from '@/lib/mk-format'

export async function POST(req: NextRequest) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Некоректний запит' }, { status: 400 })
  }

  const raw = body as Record<string, unknown>
  const slotId        = raw?.slotId as string | undefined
  const studioId      = (raw?.studio as string ?? 'sumy')
  const certificateCode = ((raw?.certificateCode as string ?? '')).trim() || undefined
  const pairPieces    = raw?.pairPieces
  const promoCode     = ((raw?.promoCode as string ?? '')).trim() || undefined
  const email         = ((raw?.email as string ?? '')).trim()
  const newsletter    = raw?.newsletter === true
  const parsed = formSchema.safeParse(body)

  if (!parsed.success || !slotId) {
    return NextResponse.json(
      { error: 'Помилка валідації', fields: parsed.success ? {} : parsed.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  // Email обов'язковий і має бути валідним
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: 'Введіть коректний email' }, { status: 400 })
  }

  const studio = getStudio(studioId)
  if (!studio) {
    return NextResponse.json({ error: 'Невідома студія' }, { status: 400 })
  }

  const spreadsheetId = getSpreadsheetId(studioId)
  const { name, surname, phone, instagram, peopleCount } = parsed.data

  const slot = await getSlotById(slotId, spreadsheetId).catch(() => null)
  if (!slot) {
    return NextResponse.json({ error: 'Слот не знайдено або вже недоступний' }, { status: 404 })
  }
  if (slot.spotsRemaining < peopleCount) {
    return NextResponse.json(
      { error: `На цей майстер-клас залишилось лише ${slot.spotsRemaining} місць` },
      { status: 409 }
    )
  }

  // ─── Формат 1+1 ───────────────────────────────────────────────────────────
  // Слот і формат мають збігатися в обидва боки. Інакше людина, яка просто
  // хоче на груповий МК, сіла б на дитячий — заради чого все й робилось.
  if (slot.format === 'pair' && !isPairPieces(pairPieces)) {
    return NextResponse.json(
      {
        error: `Це майстер-клас у форматі 1+1 — запис лише для дорослого з дитиною `
             + `${PAIR_AGE_FROM}–${PAIR_AGE_TO} років. Оберіть, будь ласка, іншу дату.`,
      },
      { status: 400 },
    )
  }
  if (slot.format !== 'pair' && pairPieces !== undefined) {
    return NextResponse.json(
      { error: 'Цей майстер-клас не у форматі 1+1' },
      { status: 400 },
    )
  }

  if (slot.format === 'pair' && isPairPieces(pairPieces)) {
    // Місць завжди рівно два — скільки прислав браузер, не питаємо
    if (slot.spotsRemaining < PAIR_SEATS) {
      return NextResponse.json(
        { error: 'На цей майстер-клас уже немає вільної пари місць' },
        { status: 409 },
      )
    }

    // Промокод на груповий МК діє і тут: 1+1 — теж груповий майстер-клас,
    // просто з фіксованою сумою на двох. Сертифіката на цей формат досі
    // немає — «на 2 особи» потрапляв би то сюди, то в Парний МК.
    let pairDiscount = 0
    let pairPromoRow: number | undefined
    if (promoCode) {
      let promoResult: Awaited<ReturnType<typeof validatePromo>>
      try {
        promoResult = await validatePromo(promoCode, spreadsheetId, 'group')
      } catch (err) {
        console.error('[POST /api/register] ❌ validatePromo 1+1:', err)
        return NextResponse.json({ error: 'Помилка перевірки промокоду. Спробуйте ще раз.' }, { status: 500 })
      }
      if (!promoResult.valid) {
        return NextResponse.json({ error: promoResult.reason }, { status: 400 })
      }
      pairDiscount = promoResult.info.discountPercent
      pairPromoRow = promoResult.info.rowIndex
    }

    // Сума — з аркуша «Prices», ніколи з браузера. Ціна діє та, що в аркуші
    // в мить оплати: саме так стара ціна лишається за тими, хто записався
    // до її підняття.
    let amount: number
    try {
      const resolved = await resolvePairPrice(pairPieces, slot.date, spreadsheetId)
      if (resolved === null) {
        console.error(`[POST /api/register] ❌ немає ціни 1+1 (${pairPieces}) у студії ${studioId}`)
        return NextResponse.json(
          { error: 'Вартість цього формату не налаштована. Напишіть нам, будь ласка, в дірект.' },
          { status: 500 },
        )
      }
      amount = Math.round(resolved * (1 - pairDiscount / 100))
    } catch (err) {
      console.error('[POST /api/register] ❌ ціна 1+1:', err)
      return NextResponse.json({ error: 'Помилка розрахунку ціни. Спробуйте ще раз.' }, { status: 500 })
    }

    try {
      const baseUrl = process.env.NEXT_PUBLIC_BASE_URL!
      const id = await savePendingOrder({
        kind: 'group-pair',
        studio: studioId,
        name, surname, phone, instagram: instagram ?? '', email, newsletter,
        peopleCount: PAIR_SEATS,
        mkDatetime: slot.datetime,
        pairPieces,
        ...(pairPromoRow ? { promoCode, promoRowIndex: pairPromoRow, discountPercent: pairDiscount } : {}),
      }, spreadsheetId)
      const description = pairDiscount > 0
        ? `МК 1+1 ${slot.date} о ${slot.time} · ${pairPiecesLabel(pairPieces)} · знижка ${pairDiscount}%`
        : `МК 1+1 ${slot.date} о ${slot.time} · ${pairPiecesLabel(pairPieces)}`
      const { invoiceUrl } = await createInvoice({
        orderReference: encodePendingRef(studioId, id),
        description,
        amount,
        returnUrl: `${baseUrl}/api/payment/return?studio=${studioId}`,
      })
      return NextResponse.json({ paymentUrl: invoiceUrl })
    } catch (err) {
      console.error('[POST /api/register] ❌ WayForPay 1+1:', err)
      return NextResponse.json(
        { error: 'Не вдалось створити посилання на оплату. Спробуйте ще раз.' },
        { status: 500 },
      )
    }
  }

  // ─── Оплата з сертифікатом ────────────────────────────────────────────────
  if (certificateCode) {
    let certResult: Awaited<ReturnType<typeof validateCertificate>>
    try {
      certResult = await validateCertificate(certificateCode, spreadsheetId)
    } catch (err) {
      console.error('[POST /api/register] ❌ validateCertificate:', err)
      return NextResponse.json({ error: 'Помилка перевірки сертифікату. Спробуйте ще раз.' }, { status: 500 })
    }

    if (!certResult.valid) {
      return NextResponse.json({ error: certResult.reason }, { status: 400 })
    }

    const extraCount = peopleCount - certResult.info.peopleCount

    // ── Тільки сертифікат — записуємо одразу ─────────────────────────────
    if (extraCount <= 0) {
      try {
        const clientFullName = await findOrCreateClient(name, surname, phone, instagram, spreadsheetId, email, newsletter)
        await appendOrder({
          clientFullName,
          mkDatetime: slot.datetime,
          peopleCount,
          orderReference: certificateCode,
          status: 'certificate',
          pricePerPerson: studio.pricePerPerson,
        }, spreadsheetId)
        await redeemCertificate(certResult.info.rowIndex, spreadsheetId)

        // Оплати не було, тож вебхук сюди не прийде — лист шлемо самі
        const when = parseMkDatetime(slot.datetime)
        if (when) {
          await safeSend('підтвердження запису', () => sendBookingConfirmation({
            studioId,
            to: email,
            clientFullName,
            mkDate: when.date,
            mkTime: when.time,
            peopleCount,
            paid: 0,
            certificateCode,
          }))
        }
      } catch (err) {
        console.error('[POST /api/register] ❌ certificate save:', err)
        return NextResponse.json({ error: 'Помилка збереження. Спробуйте ще раз.' }, { status: 500 })
      }
      return NextResponse.json({ success: true })
    }

    // ── Сертифікат + доплата — оплата спочатку ───────────────────────────
    try {
      const baseUrl = process.env.NEXT_PUBLIC_BASE_URL!
      const extraAmount = extraCount * studio.pricePerPerson
      const id = await savePendingOrder({
        kind: 'group-cert',
        studio: studioId,
        name, surname, phone, instagram: instagram ?? '', email, newsletter,
        peopleCount, mkDatetime: slot.datetime,
        certificateCode, certRowIndex: certResult.info.rowIndex,
      }, spreadsheetId)
      const description = `Сертифікат + ${extraCount} дод. учасн. · МК ${slot.date} о ${slot.time}`
      const { invoiceUrl } = await createInvoice({
        orderReference: encodePendingRef(studioId, id),
        description,
        amount: extraAmount,
        returnUrl: `${baseUrl}/api/payment/return?studio=${studioId}`,
      })
      return NextResponse.json({ paymentUrl: invoiceUrl })
    } catch (err) {
      console.error('[POST /api/register] ❌ WayForPay cert+payment invoice:', err)
      return NextResponse.json(
        { error: 'Не вдалось створити посилання на оплату. Спробуйте ще раз або зверніться до нас.' },
        { status: 500 }
      )
    }
  }

  // ─── Оплата карткою (з можливим промокодом) ──────────────────────────────
  // Промокод: перевіряємо і рахуємо знижку на сервері (не довіряємо клієнту)
  let discountPercent = 0
  let promoRowIndex: number | undefined
  if (promoCode) {
    let promoResult: Awaited<ReturnType<typeof validatePromo>>
    try {
      promoResult = await validatePromo(promoCode, spreadsheetId, 'group')
    } catch (err) {
      console.error('[POST /api/register] ❌ validatePromo:', err)
      return NextResponse.json({ error: 'Помилка перевірки промокоду. Спробуйте ще раз.' }, { status: 500 })
    }
    if (!promoResult.valid) {
      return NextResponse.json({ error: promoResult.reason }, { status: 400 })
    }
    discountPercent = promoResult.info.discountPercent
    promoRowIndex = promoResult.info.rowIndex
  }

  try {
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL!
    const fullAmount = peopleCount * studio.pricePerPerson
    const totalAmount = Math.round(fullAmount * (1 - discountPercent / 100))
    const id = await savePendingOrder({
      kind: 'group',
      studio: studioId,
      name, surname, phone, instagram: instagram ?? '', email, newsletter,
      peopleCount, mkDatetime: slot.datetime,
      ...(promoRowIndex ? { promoCode, promoRowIndex, discountPercent } : {}),
    }, spreadsheetId)
    const description = discountPercent > 0
      ? `Майстер-клас ${slot.date} о ${slot.time} · ${peopleCount} учасн. · знижка ${discountPercent}%`
      : `Майстер-клас ${slot.date} о ${slot.time} · ${peopleCount} учасн.`
    const { invoiceUrl } = await createInvoice({
      orderReference: encodePendingRef(studioId, id),
      description,
      amount: totalAmount,
      returnUrl: `${baseUrl}/api/payment/return?studio=${studioId}`,
    })
    return NextResponse.json({ paymentUrl: invoiceUrl })
  } catch (err) {
    console.error('[POST /api/register] ❌ WayForPay invoice:', err)
    return NextResponse.json(
      { error: 'Не вдалось створити посилання на оплату. Спробуйте ще раз або зверніться до нас.' },
      { status: 500 }
    )
  }
}
