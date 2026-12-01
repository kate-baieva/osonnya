import { NextRequest, NextResponse } from 'next/server'
import {
  verifyWebhookSignature,
  buildWebhookResponse,
  decodeOrderData,
  decodePendingRef,
} from '@/lib/wayforpay'
import {
  findOrCreateClient,
  appendOrder,
  updateOrderPrepayment,
  redeemCertificate,
  findOrderRowByReference,
  createCertificateRecord,
  readPendingOrder,
  redeemPromo,
  findClientEmail,
} from '@/lib/google-sheets'
import { MK_TYPE_GROUP, MK_TYPE_INDIVIDUAL } from '@/lib/mk-type'
import { appendOtherOrder } from '@/lib/other-orders'
import { getOrders, addPayment } from '@/lib/orders'
import type { Category } from '@/lib/service-categories'
import { sendPaperCertNotification, sendDigitalCertEmail } from '@/lib/mailer'
import {
  sendBookingConfirmation,
  sendCertificateToBuyer,
  parseMkDatetime,
  safeSend,
} from '@/lib/client-mail'
import { renderCertificateImage } from '@/lib/certificate-image'
import { getStudio, getSpreadsheetId } from '@/lib/studios'
import { isPairPieces, pairComment } from '@/lib/mk-format'
import { pluralLessons } from '@/lib/mk-subscription'
import { partyComment } from '@/lib/mk-party'

export async function POST(req: NextRequest) {
  let payload: Record<string, unknown>
  try {
    payload = await req.json()
  } catch {
    return NextResponse.json({ error: 'bad request' }, { status: 400 })
  }

  console.log('[webhook/wayforpay] payload:', payload)

  if (!verifyWebhookSignature(payload)) {
    console.error('[webhook/wayforpay] ❌ невірний підпис')
    return NextResponse.json({ error: 'invalid signature' }, { status: 400 })
  }

  const orderReference    = payload.orderReference as string
  const transactionStatus = payload.transactionStatus as string
  const paidAmount        = Number(payload.amount ?? 0)

  console.log(`[webhook/wayforpay] ref=${orderReference}, status=${transactionStatus}, amount=${paidAmount}`)

  if (transactionStatus === 'Approved') {
    try {
      // ── Новий формат: короткий ref → дані з аркуша Pending Orders ──────
      const pend = decodePendingRef(orderReference)
      if (pend) {
        const spreadsheetId = getSpreadsheetId(pend.studio)
        const p = await readPendingOrder(pend.id, spreadsheetId)
        if (!p) {
          console.error(`[webhook/wayforpay] ⚠️ pending не знайдено: ${orderReference}`)
          return NextResponse.json(buildWebhookResponse(orderReference))
        }

        // ── Доплата за майстер-клас ─────────────────────────────────────
        // Рядок шукаємо за ім'ям і часом МК, а не за номером: рядки
        // зсуваються, коли з аркуша щось видаляють.
        if (p.kind === 'mk-afterpay') {
          const normalize = (value: string) =>
            String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
          const orders = await getOrders(pend.studio)
          const order = orders.find((item) =>
            item.mkKey === p.mkKey
            && normalize(item.client) === normalize(p.client as string))

          if (!order) {
            console.error(`[webhook/wayforpay] ⚠️ доплата: запис не знайдено — ${p.client}, ${p.mkKey}`)
            return NextResponse.json(buildWebhookResponse(orderReference))
          }

          await addPayment(pend.studio, order.rowIndex, {
            amount: paidAmount,
            account: 'WayForPay',
          })
          console.log(`[webhook/wayforpay] ✅ доплату записано: рядок ${order.rowIndex}, ${paidAmount}`)
          return NextResponse.json(buildWebhookResponse(orderReference))
        }

        // ── Оплата послуги: коворкінг, випал, оренда, крамниця ──────────
        // Це не майстер-клас, тож іде в «Other Orders», а не в «MK Orders»
        if (p.kind === 'service') {
          const client = await findOrCreateClient(
            p.name as string, p.surname as string, p.phone as string,
            undefined, spreadsheetId, (p.email as string) || undefined,
          )
          const row = await appendOtherOrder(pend.studio, {
            client,
            amount: paidAmount || (p.amount as number),
            category: p.category as Category,
            comment: p.comment as string,
          })
          console.log(`[webhook/wayforpay] ✅ послугу записано в Other Orders: рядок ${row}`)
          return NextResponse.json(buildWebhookResponse(orderReference))
        }

        const pricePerPerson = getStudio(pend.studio)?.pricePerPerson ?? 650
        const clientFullName = await findOrCreateClient(
          p.name as string, p.surname as string, p.phone as string,
          (p.instagram as string) || undefined, spreadsheetId,
          (p.email as string) || undefined, p.newsletter === true,
        )

        const isGroupCert = p.kind === 'group-cert'
        // Формат 1+1: позначку про кількість виробів кладемо в «Comment»
        // перед службовим номером замовлення — це єдине місце, з якого
        // майстриня дізнається, один виріб ліпити чи два.
        const pairPieces = p.kind === 'group-pair' && isPairPieces(p.pairPieces)
          ? p.pairPieces
          : null
        const rowIndex = await appendOrder({
          clientFullName,
          mkDatetime: p.mkDatetime as string,
          peopleCount: p.peopleCount as number,
          orderReference: pairPieces ? pairComment(pairPieces, orderReference) : orderReference,
          status: isGroupCert ? 'certificate' : 'booked',
          // Груповий МК (карткою) — Amount = фактично сплачена сума (з урахуванням промокоду).
          // Сертифікат+доплата — повна вартість МК.
          ...(isGroupCert ? { pricePerPerson } : { totalAmount: paidAmount }),
          ...(p.promoCode ? { promoCode: p.promoCode as string } : {}),
        }, spreadsheetId)
        await updateOrderPrepayment(rowIndex, paidAmount, spreadsheetId)
        console.log(`[webhook/wayforpay] ✅ (pending) замовлення збережено: рядок ${rowIndex}`)

        if (p.kind === 'group-cert' && p.certRowIndex) {
          await redeemCertificate(p.certRowIndex as number, spreadsheetId)
          console.log(`[webhook/wayforpay] ✅ сертифікат погашено: ${p.certificateCode}`)
        }
        // Погашаємо промокод, якщо був застосований
        if (p.promoRowIndex) {
          await redeemPromo(p.promoRowIndex as number, spreadsheetId)
          console.log(`[webhook/wayforpay] ✅ промокод погашено: ${p.promoCode}`)
        }

        // Лист учаснику — останнім, уже після всіх записів у таблицю
        const when = parseMkDatetime(p.mkDatetime as string)
        if (when && p.email) {
          await safeSend('підтвердження запису', () => sendBookingConfirmation({
            studioId: pend.studio,
            to: p.email as string,
            clientFullName,
            mkDate: when.date,
            mkTime: when.time,
            peopleCount: p.peopleCount as number,
            paid: paidAmount,
            certificateCode: p.certificateCode as string | undefined,
            promoCode: p.promoCode as string | undefined,
            promoPercent: p.discountPercent as number | undefined,
            pairPieces: pairPieces ?? undefined,
          }))
        }
        return NextResponse.json(buildWebhookResponse(orderReference))
      }

      const orderData = decodeOrderData(orderReference)

      if (orderData) {
        // ── Новий формат: дані закодовані в orderReference ──────────────
        const studioId      = orderData.studio ?? 'sumy'
        const spreadsheetId = getSpreadsheetId(studioId)
        const pricePerPerson = getStudio(studioId)?.pricePerPerson ?? 650

        console.log(`[webhook/wayforpay] студія=${studioId}, декодовано:`, orderData)

        const clientFullName = await findOrCreateClient(
          orderData.n, orderData.s, orderData.p, orderData.i || undefined,
          spreadsheetId,
        )

        // ── Покупка сертифіката ──────────────────────────────────────────
        // tp: 'cert-purchase' (старий), 'cp' (звичайний), 'cpg' (груповий),
        //     'cps' (абонемент)
        const tp = orderData.tp as string
        if (tp === 'cert-purchase' || tp === 'cp' || tp === 'cpg' || tp === 'cps') {
          // certCode зберігається як 'cc' (нові замовлення) або 'certCode' (старий формат)
          const certCode = orderData.cc ?? (orderData as unknown as Record<string, string>).certCode
          if (!certCode) {
            console.error('[webhook/wayforpay] ❌ cert-purchase без certCode/cc')
          } else {
            // Формат: tp='cpg' → груповий; 'cps' → абонемент; інакше
            // 2 особи → парний; решта → індивідуальний
            const isGroup = tp === 'cpg'
            const lessons = tp === 'cps' ? orderData.ls ?? null : null
            // Для таблиці і парний, і абонемент — це individual: у списку
            // колонки «MK Type» є лише group і individual. Для листа назва
            // лишається повною.
            const mkType = isGroup ? MK_TYPE_GROUP : MK_TYPE_INDIVIDUAL
            const mkTypeLabel = isGroup ? `Груповий МК (${orderData.c} учасн.)`
              : lessons != null ? `Абонемент ${lessons} ${pluralLessons(lessons)}`
              : orderData.c === 2 ? 'Парний МК'
              : `Індивідуальний МК (${orderData.c} учасн.)`
            const certPrice = orderData.amt ?? paidAmount

            await createCertificateRecord({
              buyerName: clientFullName,
              buyerPhone: orderData.p,
              buyerInstagram: orderData.i ?? '',
              peopleCount: orderData.c,
              mkType,
              price: certPrice,
              certCode,
              kind: orderData.ct === 'p' ? 'паперовий' : 'електронний',
            }, spreadsheetId)
            console.log(`[webhook/wayforpay] ✅ сертифікат створено: ${certCode}`)

            const studio = getStudio(studioId)
            const common = {
              certCode, mkType: mkTypeLabel, peopleCount: orderData.c, price: certPrice,
              buyerName: clientFullName, buyerPhone: orderData.p, buyerInstagram: orderData.i ?? '',
              studioName: studio?.name ?? studioId,
            }

            // Пошта покупця в номер замовлення не влазить, тож її зберегли
            // в «Clients» ще до оплати — звідти й беремо
            const buyerEmail = await findClientEmail(clientFullName, spreadsheetId)
            const expiresAt = new Date()
            expiresAt.setMonth(expiresAt.getMonth() + 3)

            if (orderData.ct === 'p') {
              // Паперовий — сповіщення студії, щоб його підготували
              sendPaperCertNotification(common)
                .catch((e) => console.warn('[webhook] paper email не надіслано:', e))

              await safeSend('паперовий сертифікат покупцю', () => sendCertificateToBuyer({
                studioId, to: buyerEmail, certCode, mkTypeLabel, isGroup,
                peopleCount: orderData.c, price: certPrice, expiresAt,
              }))
            } else if (orderData.ct === 'd') {
              // Електронний — генеруємо картинку й надсилаємо вкладенням
              try {
                const imageBuffer = await renderCertificateImage({
                  certCode, peopleCount: orderData.c, isGroup, expiresAt,
                  mkLabel: mkTypeLabel,
                  instagram: studio?.instagramHandle ?? '@osonnya.ceramics',
                })
                await sendDigitalCertEmail({
                  ...common, city: studio?.city ?? studioId, imageBuffer,
                })
                await safeSend('електронний сертифікат покупцю', () => sendCertificateToBuyer({
                  studioId, to: buyerEmail, certCode, mkTypeLabel, isGroup,
                  peopleCount: orderData.c, price: certPrice, expiresAt,
                  imageBuffer,
                }))
              } catch (e) {
                console.warn('[webhook] digital email не надіслано:', e)
              }
            }
          }
          return NextResponse.json(buildWebhookResponse(orderReference))
        }

        // ── Бронювання МК (груповий, індивідуальний або дитяче свято) ────
        // Свято для таблиці — такий самий individual; відрізняє його лише
        // позначка в «Comment», з якої майстриня дізнається, що це свято,
        // скільком дітям готувати місця й чи лишаються вони ще на годину.
        const isParty = orderData.tp === 'party'
        const isIndividual = orderData.tp === 'individual' || isParty

        const rowIndex = await appendOrder({
          clientFullName,
          mkDatetime: orderData.d,
          peopleCount: orderData.c,
          orderReference: isParty
            ? partyComment(orderData.c, orderData.eh === 1, orderReference)
            : orderReference,
          status: orderData.st === 'cert+payment' ? 'certificate' : 'booked',
          ...(isIndividual
            ? { totalAmount: orderData.amt, mkType: 'individual' }
            : { pricePerPerson }),
        }, spreadsheetId)

        await updateOrderPrepayment(rowIndex, paidAmount, spreadsheetId)
        console.log(`[webhook/wayforpay] ✅ замовлення збережено: рядок ${rowIndex}, сума ${paidAmount}`)

        // Якщо cert+payment — погашаємо сертифікат
        if (orderData.cert && orderData.cri) {
          await redeemCertificate(orderData.cri, spreadsheetId)
          console.log(`[webhook/wayforpay] ✅ сертифікат погашено: ${orderData.cert}`)
        }

        // Індивідуальний МК бере лише передоплату — решту платять у студії,
        // тож у листі має бути дві суми
        const when = parseMkDatetime(orderData.d)
        const email = await findClientEmail(clientFullName, spreadsheetId)
        if (when && email) {
          const total = isIndividual ? (orderData.amt ?? paidAmount) : paidAmount
          await safeSend('підтвердження запису', () => sendBookingConfirmation({
            studioId,
            to: email,
            clientFullName,
            mkDate: when.date,
            mkTime: when.time,
            peopleCount: orderData.c,
            paid: paidAmount,
            due: Math.max(0, total - paidAmount),
            certificateCode: orderData.cert,
          }))
        }
      } else {
        // ── Запасний варіант для старих замовлень ───────────────────────
        const found = await findOrderRowByReference(orderReference)
        if (found !== null) {
          await updateOrderPrepayment(found.rowIndex, paidAmount)
          console.log(`[webhook/wayforpay] ✅ (legacy) передоплату записано, рядок ${found.rowIndex}`)
        } else {
          console.warn(`[webhook/wayforpay] ⚠️ замовлення не знайдено: ${orderReference}`)
        }
      }
    } catch (err) {
      console.error('[webhook/wayforpay] ❌ помилка обробки:', err)
    }
  }

  return NextResponse.json(buildWebhookResponse(orderReference))
}
