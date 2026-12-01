import { google } from 'googleapis'
import crypto from 'crypto'
import { config } from './config'
import { sheetMkType } from './mk-type'
import { isPairType, pairPriceLabel } from './mk-format'
import { PARTY_EXTRA_HOUR_LABEL, partyPriceLabel } from './mk-party'
import { isSubscriptionLabel } from './mk-subscription'
import type { Slot } from '@/types'

function getAuth() {
  const raw = process.env.GOOGLE_CREDENTIALS ?? ''
  if (!raw) throw new Error('GOOGLE_CREDENTIALS is not set')
  const credentials = JSON.parse(raw)
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  })
}

function getSheets() {
  return google.sheets({ version: 'v4', auth: getAuth() })
}

// У Google ліміт 60 читань на хвилину, а одна сторінка читає ті самі діапазони
// по кілька разів — розклад і список записів обидва тягнуть «MK Orders».
// Через це сторінка майстер-класу почала падати через раз.
//
// Тому читання кешуються на кілька секунд, а будь-який запис скидає кеш —
// щоб зміна, зроблена в застосунку, ніколи не показувалась застарілою.
const READ_TTL_MS = 20_000

const readCache = new Map<string, { at: number; rows: string[][] }>()
const inFlightReads = new Map<string, Promise<string[][]>>()

function invalidateReadCache(): void {
  readCache.clear()
}

export async function readValues(spreadsheetId: string, range: string): Promise<string[][]> {
  const key = `${spreadsheetId}|${range}`

  const cached = readCache.get(key)
  if (cached && Date.now() - cached.at < READ_TTL_MS) return cached.rows

  const running = inFlightReads.get(key)
  if (running) return running

  const request = getSheets().spreadsheets.values
    .get({ spreadsheetId, range })
    .then((res) => {
      const rows = (res.data.values ?? []) as string[][]
      readCache.set(key, { at: Date.now(), rows })
      return rows
    })

  inFlightReads.set(key, request)
  try {
    return await request
  } finally {
    inFlightReads.delete(key)
  }
}

// Клієнт, у якого запис додатково скидає кеш читань.
// Весь код застосунку ходить саме через нього, тож окремо про це думати не треба.
function withCacheInvalidation(client: ReturnType<typeof getSheets>) {
  const patch = (owner: Record<string, unknown>, method: string) => {
    const original = owner[method]
    if (typeof original !== 'function') return
    owner[method] = async (...args: unknown[]) => {
      const result = await (original as (...a: unknown[]) => Promise<unknown>).apply(owner, args)
      invalidateReadCache()
      return result
    }
  }

  const values = client.spreadsheets.values as unknown as Record<string, unknown>
  for (const method of ['update', 'append', 'batchUpdate', 'clear']) patch(values, method)
  patch(client.spreadsheets as unknown as Record<string, unknown>, 'batchUpdate')

  return client
}

export function getSheetsClient() {
  return withCacheInvalidation(getSheets())
}

// Повертає числовий sheetId (gid) для аркуша за назвою
async function getSheetIdByName(sheetName: string, spreadsheetId: string): Promise<number | null> {
  const sheets = getSheets()
  const res = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'sheets(properties(sheetId,title))',
  })
  const sheet = res.data.sheets?.find((s) => s.properties?.title === sheetName)
  return sheet?.properties?.sheetId ?? null
}

// Копіює data validation (спадні меню) з одного рядка в інший
async function copyRowDataValidation(
  fromRow: number,  // 1-indexed
  toRow: number,    // 1-indexed
  sheetId: number,
  spreadsheetId: string,
): Promise<void> {
  const sheets = getSheets()
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [{
        copyPaste: {
          source: {
            sheetId,
            startRowIndex: fromRow - 1,
            endRowIndex: fromRow,
            startColumnIndex: 0,
            endColumnIndex: 20,
          },
          destination: {
            sheetId,
            startRowIndex: toRow - 1,
            endRowIndex: toRow,
            startColumnIndex: 0,
            endColumnIndex: 20,
          },
          pasteType: 'PASTE_DATA_VALIDATION',
        },
      }],
    },
  })
}

// Підтримує формати:
//   "2/15/2025 15:30:00"  (Google Sheets M/D/YYYY)
//   "2025-02-15 15:30:00" (ISO-like)
function parseDatetime(raw: string): { date: string; time: string } | null {
  if (!raw) return null
  const str = raw.trim()

  // M/D/YYYY H:MM:SS  або  M/D/YYYY H:MM
  const mdy = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/)
  if (mdy) {
    const [, month, day, year, hour, minute] = mdy
    const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
    const time  = `${hour.padStart(2, '0')}:${minute}`
    return { date, time }
  }

  // YYYY-MM-DD HH:MM:SS  або ISO
  const normalized = str.replace(' ', 'T')
  const dt = new Date(normalized)
  if (isNaN(dt.getTime())) return null
  return { date: normalized.slice(0, 10), time: normalized.slice(11, 16) }
}

function rowToSlot(row: string[], rowIndex: number, typeIndex: number): Slot | null {
  const datetimeRaw   = (row[0] ?? '').trim()   // A: Date (datetime)
  const capacity      = Number(row[1] ?? 0)      // B: Capacity
  const registeredRaw = (row[2] ?? '').trim()    // C: # of sign ups [auto]
  const eventId       = (row[3] ?? '').trim()    // D: EventId
  const title         = (row[4] ?? '').trim()    // E: Name
  const typeRaw       = typeIndex >= 0 ? (row[typeIndex] ?? '').trim() : ''

  const parsed = parseDatetime(datetimeRaw)
  if (!parsed) return null

  const today = new Date()
  today.setHours(0, 0, 0, 0)
  if (new Date(parsed.date) < today) return null

  const registered    = /^\d+$/.test(registeredRaw) ? Number(registeredRaw) : 0
  const spotsRemaining = capacity - registered
  if (spotsRemaining <= 0) return null

  return {
    id: eventId || `row_${rowIndex}`,
    datetime: datetimeRaw,
    date: parsed.date,
    time: parsed.time,
    title,
    capacity,
    registered,
    spotsRemaining,
    format: isPairType(typeRaw) ? 'pair' : 'group',
  }
}

// ─── Slots ───────────────────────────────────────────────────────────────────

export async function getSlots(spreadsheetId?: string): Promise<Slot[]> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const startRow = config.dataRows.slots

  // Колонку «Type» шукаємо за назвою заголовка, а не за буквою: у неї
  // вже зазирає `lib/schedule.ts`, і класти сюди другу здогадку про місце
  // колонки означає зламатись тоді, коли в аркуш допишуть ще одну.
  const header = await sheets.spreadsheets.values.get({
    spreadsheetId: sid,
    range: `${config.sheets.slots}!A${startRow - 1}:Z${startRow - 1}`,
  })
  const typeIndex = ((header.data.values?.[0] ?? []) as string[])
    .findIndex((name) => String(name ?? '').trim().toLowerCase() === 'type')

  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sid,
    range: `${config.sheets.slots}!A${startRow}:Z`,
  })
  const rows = (res.data.values ?? []) as string[][]
  return rows
    .map((row, i) => rowToSlot(row, startRow + i, typeIndex))
    .filter((s): s is Slot => s !== null)
}

export async function getSlotById(slotId: string, spreadsheetId?: string): Promise<Slot | null> {
  const slots = await getSlots(spreadsheetId)
  return slots.find((s) => s.id === slotId) ?? null
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

// Формат MM/DD/YY HH:MM:SS (як в існуючих записах таблиці)
function formatDateSheet(d: Date): string {
  const mm  = String(d.getMonth() + 1).padStart(2, '0')
  const dd  = String(d.getDate()).padStart(2, '0')
  const yy  = String(d.getFullYear()).slice(2)
  const hh  = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  const ss  = String(d.getSeconds()).padStart(2, '0')
  return `${mm}/${dd}/${yy} ${hh}:${min}:${ss}`
}

// Знаходить перший порожній рядок після останнього запису
async function findNextRow(sheetName: string, startRow: number, spreadsheetId?: string): Promise<number> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sid,
    range: `${sheetName}!A${startRow}:A`,
  })
  const rows = (res.data.values ?? []) as string[][]
  let lastFilled = startRow - 1
  for (let i = 0; i < rows.length; i++) {
    if ((rows[i]?.[0] ?? '').trim() !== '') {
      lastFilled = startRow + i
    }
  }
  return lastFilled + 1
}

// ─── Clients ─────────────────────────────────────────────────────────────────

// Нормалізація для порівняння клієнтів
function normName(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ')
}
// Телефон → лише останні 9 цифр (щоб 0XX, +380XX, 380XX збігалися)
function normPhone(p: string): string {
  const digits = p.replace(/\D/g, '')
  return digits.slice(-9)
}

// Пошта клієнта за повним ім'ям. Потрібна листам, які надсилаються не одразу
// після форми, а пізніше: нагадуванню напередодні й сповіщенню про вироби —
// там з контактів відома лише колонка «Client».
//
// Повертає порожній рядок, якщо клієнта немає або пошту не вказано: лист
// просто не піде, і це не привід ламати те, що його спричинило.
export async function findClientEmail(
  clientFullName: string,
  spreadsheetId?: string,
): Promise<string> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const want = normName(clientFullName)
  if (!want) return ''

  try {
    const rows = await readValues(sid, `${config.sheets.clients}!A${config.dataRows.clients}:F`)
    for (const row of rows) {
      const full = normName(`${row[0] ?? ''} ${row[1] ?? ''}`)
      if (full && full === want) return String(row[5] ?? '').trim()
    }
  } catch (error) {
    console.warn('[findClientEmail] контакти недоступні:', (error as Error).message)
  }
  return ''
}

// Шукає клієнта за повним збігом імені + прізвища + телефону.
// Якщо знайдено — повертає наявне повне ім'я (новий запис не додається).
// Інакше — додає новий запис. Повертає повне ім'я.
export async function findOrCreateClient(
  name: string,
  surname: string,
  phone: string,
  instagram?: string,
  spreadsheetId?: string,
  email?: string,
  newsletter?: boolean,
): Promise<string> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const startRow = config.dataRows.clients
  // F = Email, G = Розсилка (E = Full Name [auto] — не чіпаємо)
  const newsVal = newsletter ? 'так' : ''

  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sid,
    range: `${config.sheets.clients}!A${startRow}:D`,
  })

  const wantName    = normName(name)
  const wantSurname = normName(surname)
  const wantPhone   = normPhone(phone)

  const rows = (res.data.values ?? []) as string[][]
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const existingName    = normName(row[0] ?? '')
    const existingSurname = normName(row[1] ?? '')
    const existingPhone   = normPhone(row[2] ?? '')

    // Повний збіг усіх трьох полів — використовуємо наявний запис
    if (existingName === wantName && existingSurname === wantSurname && existingPhone === wantPhone) {
      // Оновлюємо email / розсилку, якщо email передано
      if (email) {
        const rowIndex = startRow + i
        await sheets.spreadsheets.values.update({
          spreadsheetId: sid,
          range: `${config.sheets.clients}!F${rowIndex}:G${rowIndex}`,
          valueInputOption: 'RAW',
          requestBody: { values: [[email, newsVal]] },
        }).catch(() => {})
      }
      return `${(row[0] ?? '').trim()} ${(row[1] ?? '').trim()}`.trim()
    }
  }

  const nextRow = await findNextRow(config.sheets.clients, config.dataRows.clients, sid)
  await sheets.spreadsheets.values.update({
    spreadsheetId: sid,
    range: `${config.sheets.clients}!A${nextRow}:D${nextRow}`,
    valueInputOption: 'RAW',
    requestBody: { values: [[name, surname, phone, instagram ?? '']] },
  })
  // Email + розсилка окремо (щоб не зачепити колонку E з автоформулою)
  if (email) {
    await sheets.spreadsheets.values.update({
      spreadsheetId: sid,
      range: `${config.sheets.clients}!F${nextRow}:G${nextRow}`,
      valueInputOption: 'RAW',
      requestBody: { values: [[email, newsVal]] },
    }).catch(() => {})
  }

  return `${name} ${surname}`.trim()
}

// ─── Pending Orders (тимчасове сховище до підтвердження оплати) ───────────────
// Повні дані замовлення зберігаємо в окремому аркуші, а в orderReference кладемо
// лише короткий id. Так імена/email будь-якої довжини не ламають ліміт WayForPay.

const ensuredPendingSheets = new Set<string>()

async function ensurePendingSheet(spreadsheetId: string): Promise<void> {
  if (ensuredPendingSheets.has(spreadsheetId)) return
  const sheets = getSheets()
  const meta = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'sheets(properties(title))',
  })
  const exists = meta.data.sheets?.some((s) => s.properties?.title === config.sheets.pending)
  if (!exists) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests: [{ addSheet: { properties: { title: config.sheets.pending } } }] },
    })
  }
  ensuredPendingSheets.add(spreadsheetId)
}

export async function savePendingOrder(
  payload: Record<string, unknown>,
  spreadsheetId?: string,
): Promise<string> {
  const sid = spreadsheetId ?? config.spreadsheetId
  await ensurePendingSheet(sid)
  const sheets = getSheets()
  const id = crypto.randomBytes(8).toString('hex') // 16 hex символів
  const nextRow = await findNextRow(config.sheets.pending, 1, sid)
  await sheets.spreadsheets.values.update({
    spreadsheetId: sid,
    range: `${config.sheets.pending}!A${nextRow}:C${nextRow}`,
    valueInputOption: 'RAW',
    requestBody: { values: [[id, JSON.stringify(payload), formatDateSheet(new Date())]] },
  })
  return id
}

export async function readPendingOrder(
  id: string,
  spreadsheetId?: string,
): Promise<Record<string, unknown> | null> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sid,
    range: `${config.sheets.pending}!A1:B`,
  })
  const rows = (res.data.values ?? []) as string[][]
  for (const r of rows) {
    if ((r[0] ?? '').trim() === id) {
      try { return JSON.parse(r[1] ?? '{}') } catch { return null }
    }
  }
  return null
}

// ─── Orders ──────────────────────────────────────────────────────────────────

// Повертає номер рядка, щоб вебхук міг оновити передоплату
export async function appendOrder(
  data: {
    clientFullName: string
    mkDatetime: string
    peopleCount: number
    orderReference: string
    status?: string          // 'booked' (default) | 'certificate'
    certificateCode?: string
    pricePerPerson?: number  // 650 для Сум, 700 для ІФ (для групового МК)
    totalAmount?: number     // явна сума (з урахуванням знижки промокоду)
    mkType?: string          // 'group' (default) | 'individual'
    promoCode?: string       // застосований промокод (колонка S)
  },
  spreadsheetId?: string,
): Promise<number> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const now = formatDateSheet(new Date())
  const nextRow = await findNextRow(config.sheets.orders, config.dataRows.orders, sid)
  const totalAmount = data.totalAmount ?? data.peopleCount * (data.pricePerPerson ?? 650)

  // Колонки A–O: Order DateTime, Client, Amount, Prepayment, Prepay Date,
  // Prepay Account, Type, MK DateTime, # of People, Afterpayment,
  // Afterpay Date, Afterpay Account, Certificate #, Status, Comment
  await sheets.spreadsheets.values.update({
    spreadsheetId: sid,
    range: `${config.sheets.orders}!A${nextRow}:O${nextRow}`,
    valueInputOption: 'RAW',
    requestBody: {
      values: [[
        now,                              // A: Order DateTime
        data.clientFullName,              // B: Client
        totalAmount,                      // C: Amount
        '',                               // D: Prepayment
        '',                               // E: Prepay Date
        '',                               // F: Prepay Account
        data.mkType ?? 'group',           // G: Type
        data.mkDatetime,                  // H: MK DateTime
        data.peopleCount,                 // I: # of People
        '',                               // J: Afterpayment
        '',                               // K: Afterpay Date
        '',                               // L: Afterpay Account
        data.certificateCode ?? '',       // M: Certificate #
        data.status ?? 'booked',          // N: Status
        data.orderReference,              // O: Comment
      ]],
    },
  })

  // ── Промокод у колонку S (якщо застосований) ────────────────────────────
  if (data.promoCode) {
    await sheets.spreadsheets.values.update({
      spreadsheetId: sid,
      range: `${config.sheets.orders}!S${nextRow}`,
      valueInputOption: 'RAW',
      requestBody: { values: [[data.promoCode]] },
    }).catch((e) => console.warn('[appendOrder] не вдалось записати промокод:', e))
  }

  // ── Копіюємо data validation (спадні меню) з рядка вище ─────────────────
  try {
    const ordersSheetId = await getSheetIdByName(config.sheets.orders, sid)
    if (ordersSheetId !== null) {
      const fromRow = nextRow - 1  // рядок вище (заголовок або попередній запис)
      await copyRowDataValidation(fromRow, nextRow, ordersSheetId, sid)
    }
  } catch (err) {
    // Не критично — логуємо але не зупиняємо виконання
    console.warn('[appendOrder] не вдалось скопіювати data validation:', err)
  }

  // ── Оновлюємо подію в календарі: кількість записів мала змінитись ────────
  try {
    const studioId = sid === process.env.GOOGLE_SPREADSHEET_ID_IF ? 'if' : 'sumy'
    const { syncEventForSlot } = await import('./schedule')
    await syncEventForSlot(studioId, data.mkDatetime)
  } catch (err) {
    console.warn('[appendOrder] подію в календарі не оновлено:', err)
  }

  return nextRow
}

// Знаходить рядок замовлення за orderReference (у колонці O — Comment)
export async function findOrderRowByReference(
  orderReference: string,
  spreadsheetId?: string,
): Promise<{ rowIndex: number; certificateCode: string } | null> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const startRow = config.dataRows.orders

  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sid,
    range: `${config.sheets.orders}!M${startRow}:O`,
  })

  const rows = (res.data.values ?? []) as string[][]
  for (let i = 0; i < rows.length; i++) {
    const comment = (rows[i]?.[2] ?? '').trim()
    if (comment === orderReference) {
      return {
        rowIndex: startRow + i,
        certificateCode: (rows[i]?.[0] ?? '').trim(),
      }
    }
  }
  return null
}

// Заповнює передоплату після успішної оплати через WayForPay
export async function updateOrderPrepayment(
  rowIndex: number,
  amount: number,
  spreadsheetId?: string,
): Promise<void> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const payDate = formatDateSheet(new Date())

  // D: Prepayment, E: Prepay Date, F: Prepay Account
  await sheets.spreadsheets.values.update({
    spreadsheetId: sid,
    range: `${config.sheets.orders}!D${rowIndex}:F${rowIndex}`,
    valueInputOption: 'RAW',
    requestBody: { values: [[amount, payDate, 'WayForPay']] },
  })
}

// ─── Certificates ─────────────────────────────────────────────────────────────

export interface CertificateInfo {
  rowIndex: number
  code: string
  peopleCount: number
  type: string
  expiresAt: Date
}

export async function validateCertificate(
  code: string,
  spreadsheetId?: string,
  requiredMkType?: string,   // якщо передано — тип у сертифікаті має містити це значення
): Promise<{ valid: true; info: CertificateInfo } | { valid: false; reason: string }> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const startRow = config.dataRows.certificates

  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sid,
    range: `${config.sheets.certificates}!A${startRow}:J`,
  })

  const rows = (res.data.values ?? []) as string[][]
  const trimmed = code.trim()

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const certCode = (row[6] ?? '').trim()  // G: номер сертифікату
    if (certCode !== trimmed) continue

    const usedRaw = (row[9] ?? '').trim()   // J: чекбокс
    if (usedRaw === 'TRUE' || usedRaw === 'true' || usedRaw === '1') {
      return { valid: false, reason: 'Цей сертифікат вже використано' }
    }

    const expiryRaw = (row[4] ?? '').trim() // E: термін дії MM/DD/YYYY
    const [month, day, year] = expiryRaw.split('/').map(Number)
    const expiresAt = new Date(year, month - 1, day, 23, 59, 59, 999)
    if (isNaN(expiresAt.getTime())) {
      return { valid: false, reason: 'Не вдалося перевірити термін дії сертифікату' }
    }
    if (expiresAt < new Date()) {
      return { valid: false, reason: 'Термін дії сертифікату закінчився' }
    }

    const peopleCount = Number(row[3] ?? 1) // D
    const type = (row[5] ?? '').trim()       // F

    // Перевіряємо тип МК (для індивідуального — має бути 'individual' або 'Індивідуальний')
    if (requiredMkType && !type.toLowerCase().includes(requiredMkType.toLowerCase())) {
      return { valid: false, reason: 'Цей сертифікат не підходить для індивідуального майстер-класу' }
    }

    return {
      valid: true,
      info: { rowIndex: startRow + i, code: certCode, peopleCount, type, expiresAt },
    }
  }

  return { valid: false, reason: 'Сертифікат не знайдено' }
}

// ─── Ціни ───────────────────────────────────────────────────────────────────

/**
 * Рядок з аркуша «Prices».
 *
 * `priceWeekday` / `priceWeekend` — завжди **сума за весь майстер-клас**,
 * навіть коли в аркуші стоїть ціна за особу: множення робиться тут, в одному
 * місці, щоб решта застосунку працювала з сумами, як працювала завжди.
 */
export interface IndividualPrice {
  peopleCount: number
  label: string
  priceWeekday: number
  priceWeekend: number | null  // null для студій без різниці будній/вихідний
  /** Ціна за особу з колонки E, якщо вона там є — лише щоб показати на екрані */
  pricePerPerson: number | null
}

/** Формат, до якого належить рядок аркуша «Prices» */
export type PriceKind = 'group' | 'individual' | 'pair' | 'party' | 'subscription'

/**
 * До якого формату належить рядок. Визначаємо **за назвою**: колонка «Amount»
 * місцями має друкарські помилки, а «Comment» у франківській таблиці зайнята
 * приміткою.
 *
 * Усе, чого немає в цьому переліку (оренда, абонементи, додаткова година
 * святкування), у списки цін не потрапляє навмисно: ці рядки або читаються
 * окремо, або в застосунку не потрібні. Додала новий формат в аркуш — додай
 * його і сюди, інакше він просто не з'явиться.
 */
function priceKind(service: string): PriceKind | null {
  const low = service.trim().toLowerCase()
  if (!low || low.includes('service') || low.includes('оренд')) return null
  if (isPairType(service)) return 'pair'
  if (isSubscriptionLabel(service)) return 'subscription'
  if (low.includes('дитяче свято')) return 'party'
  if (low.includes('груповий')) return 'group'
  if (low.includes('індивідуальний') || low.includes('парний')) return 'individual'
  return null
}

function priceNumber(value: string | undefined): number | null {
  const parsed = parseInt(String(value ?? '').trim())
  return isNaN(parsed) ? null : parsed
}

/**
 * Скільки осіб у форматі. Беремо з назви рядка, а не з «Amount» — там є
 * друкарські помилки (в сумській таблиці «на 4 людини» має Amount = 3).
 */
function pricePeopleCount(service: string, kind: PriceKind): number | null {
  const fromName = service.match(/(\d+)\s*(люд|діт|осіб|особ)/)
  if (fromName) return parseInt(fromName[1])
  // В абонементі число в назві — це заняття, а не люди: сертифікат завжди
  // на одну особу. Інакше «Абонемент 3 заняття» став би форматом на трьох.
  if (kind === 'subscription') return 1
  // Назви, у яких кількості немає: «Парний МК» — двоє, «Груповий МК» — ціна
  // за одну особу, «МК 1+1» — завжди двоє.
  if (service.trim().toLowerCase().includes('парний')) return 2
  if (kind === 'pair') return 2
  if (kind === 'group') return 1
  return null
}

/** Усі рядки аркуша «Prices», одним кешованим читанням на студію */
async function readPricesRows(spreadsheetId: string): Promise<string[][]> {
  return readValues(spreadsheetId, 'Prices!A1:F40')
}

/**
 * Спільна логіка читання аркуша «Prices».
 *
 * Колонки: A назва · B Amount (не читаємо) · C сума буднього дня ·
 * D сума вихідного (у Сумах; у Франківську там примітка) ·
 * **E ціна за особу** · F ціна за особу у вихідний.
 *
 * Колонка E з'явилася 01.12.2026 разом із новим способом рахування: якщо вона
 * заповнена, сума = ціна за особу × кількість осіб, а C лишається
 * людиночитним підсумком і запасним варіантом. Так аркуш і код не можуть
 * розійтися: поки E порожня, усе працює по-старому, за сумами з C.
 *
 * Виняток — формат 1+1: там сума фіксована на двох і її множити не можна,
 * тож колонку E для цих рядків не читаємо взагалі.
 */
async function parsePricesSheet(
  spreadsheetId: string,
  kinds: PriceKind[],
): Promise<IndividualPrice[]> {
  const rows = await readPricesRows(spreadsheetId)
  const result: IndividualPrice[] = []

  for (const row of rows) {
    const service = (row[0] ?? '').trim()
    const kind = priceKind(service)
    if (!kind || !kinds.includes(kind)) continue

    const peopleCount = pricePeopleCount(service, kind)
    if (!peopleCount) continue

    let priceWeekday = priceNumber(row[2])
    let priceWeekend = priceNumber(row[3])

    const perPerson = kind === 'pair' ? null : priceNumber(row[4])
    if (perPerson != null) {
      priceWeekday = perPerson * peopleCount
      const perPersonWeekend = priceNumber(row[5])
      priceWeekend = perPersonWeekend != null ? perPersonWeekend * peopleCount : null
    }

    if (priceWeekday == null) continue

    result.push({ peopleCount, label: service, priceWeekday, priceWeekend, pricePerPerson: perPerson })
  }

  return result.sort((a, b) => a.peopleCount - b.peopleCount)
}

// Тільки індивідуальні МК (для сторінки індивідуального запису)
export async function getIndividualPrices(spreadsheetId?: string): Promise<IndividualPrice[]> {
  return parsePricesSheet(spreadsheetId ?? config.spreadsheetId, ['individual'])
}

// Все, на що продається сертифікат: груповий за особу, індивідуальні
// (разом із «Парним МК») і абонементи на кілька занять
export async function getAllMkPrices(spreadsheetId?: string): Promise<IndividualPrice[]> {
  return parsePricesSheet(spreadsheetId ?? config.spreadsheetId, ['group', 'individual', 'subscription'])
}

// Ціни формату 1+1: один виріб на двох і два окремі вироби
export async function getPairPrices(spreadsheetId?: string): Promise<IndividualPrice[]> {
  return parsePricesSheet(spreadsheetId ?? config.spreadsheetId, ['pair'])
}

// Ціни дитячого свята — рядок на кожну кількість дітей
export async function getPartyPrices(spreadsheetId?: string): Promise<IndividualPrice[]> {
  return parsePricesSheet(spreadsheetId ?? config.spreadsheetId, ['party'])
}

/**
 * Ціна формату 1+1 — завжди з аркуша, ніколи з браузера.
 * Шукає рядок за точною назвою («МК 1+1 один виріб» / «МК 1+1 два вироби»),
 * а не за кількістю людей: двійка там збігається з Парним МК.
 * Вихідного дня бере ціну вихідного, якщо вона заповнена.
 */
export async function resolvePairPrice(
  pieces: 'one' | 'two',
  dateStr: string,
  spreadsheetId?: string,
): Promise<number | null> {
  const prices = await getPairPrices(spreadsheetId)
  const label = pairPriceLabel(pieces).toLowerCase()
  const entry = prices.find((p) => p.label.trim().toLowerCase() === label)
  if (!entry) return null

  const [y, m, d] = dateStr.split('-').map(Number)
  const dow = new Date(y, m - 1, d).getDay()
  const weekend = dow === 0 || dow === 6
  return weekend && entry.priceWeekend != null ? entry.priceWeekend : entry.priceWeekday
}

/**
 * Ціна додаткової години святкування — окремий рядок аркуша «Prices».
 * У списки цін він не потрапляє: це не формат МК, а доплата.
 */
export async function getExtraHourPrice(spreadsheetId?: string): Promise<number | null> {
  const rows = await readPricesRows(spreadsheetId ?? config.spreadsheetId)
  const label = PARTY_EXTRA_HOUR_LABEL.trim().toLowerCase()
  const row = rows.find((r) => (r[0] ?? '').trim().toLowerCase() === label)
  if (!row) return null
  return priceNumber(row[4]) ?? priceNumber(row[2])
}

/**
 * Сума дитячого свята — завжди з аркуша, ніколи з браузера.
 * Шукає рядок за точною назвою («Дитяче свято на 5 дітей»), бо кількість
 * дітей збігається з кількістю людей в індивідуальному МК.
 * Повертає null, якщо такого рядка немає або додаткову годину нема за чим
 * порахувати: краще не записати, ніж узяти суму зі стелі.
 */
export async function resolvePartyPrice(
  childrenCount: number,
  extraHour: boolean,
  dateStr: string,
  spreadsheetId?: string,
): Promise<number | null> {
  const prices = await getPartyPrices(spreadsheetId)
  const label = partyPriceLabel(childrenCount).toLowerCase()
  const entry = prices.find((p) => p.label.trim().toLowerCase() === label)
  if (!entry) return null

  const [y, m, d] = dateStr.split('-').map(Number)
  const dow = new Date(y, m - 1, d).getDay()
  const weekend = dow === 0 || dow === 6
  const base = weekend && entry.priceWeekend != null ? entry.priceWeekend : entry.priceWeekday

  if (!extraHour) return base

  const extra = await getExtraHourPrice(spreadsheetId)
  if (extra == null) return null
  return base + extra
}

// Повертає наступний числовий номер сертифіката (продовжує наявну нумерацію).
// Коди з літерами (старі WEB-...) ігноруються. Якщо числових немає — починає з 10000.
export async function getNextCertNumber(spreadsheetId?: string): Promise<string> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const startRow = config.dataRows.certificates

  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sid,
    range: `${config.sheets.certificates}!G${startRow}:G`,
  })

  const rows = (res.data.values ?? []) as string[][]
  let max = 9999  // щоб перший номер був 10000
  for (const r of rows) {
    const v = (r[0] ?? '').trim()
    if (/^\d+$/.test(v)) {
      const n = parseInt(v, 10)
      if (n > max) max = n
    }
  }
  return String(max + 1)
}

// Записує новий сертифікат після успішної оплати
export async function createCertificateRecord(
  data: {
    buyerName: string
    buyerPhone: string
    buyerInstagram: string
    peopleCount: number
    mkType: string   // назва формату МК або значення списку; нормалізується нижче
    price: number
    certCode: string
    kind?: string // «паперовий» / «електронний» — щоб знати, за ким чекати
  },
  spreadsheetId?: string,
): Promise<void> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const now = new Date()
  const orderDate = formatDateSheet(now)

  // Термін дії — 3 місяці від дати купівлі
  const expiresAt = new Date(now)
  expiresAt.setMonth(expiresAt.getMonth() + 3)
  const mm   = String(expiresAt.getMonth() + 1).padStart(2, '0')
  const dd   = String(expiresAt.getDate()).padStart(2, '0')
  const yyyy = expiresAt.getFullYear()
  const expiresStr = `${mm}/${dd}/${yyyy}`

  const nextRow = await findNextRow(config.sheets.certificates, config.dataRows.certificates, sid)

  await sheets.spreadsheets.values.update({
    spreadsheetId: sid,
    range: `${config.sheets.certificates}!A${nextRow}:M${nextRow}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: {
      values: [[
        orderDate,              // A: Order DateTime
        data.buyerName,         // B: Client
        data.price,             // C: Amount
        data.peopleCount,       // D: # of People
        expiresStr,             // E: Due Date (MM/DD/YYYY)
        sheetMkType(data.mkType), // F: MK Type — строгий список group/individual
        data.certCode,          // G: Number
        orderDate,              // H: Payment Date
        'WayForPay',            // I: Payment Account
        false,                  // J: Utilized? = FALSE
        '',                     // K: Expired [auto]
        '',                     // L: Column 1
        data.kind ?? '',        // M: Тип
      ]],
    },
  })
}

export async function redeemCertificate(rowIndex: number, spreadsheetId?: string): Promise<void> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  await sheets.spreadsheets.values.update({
    spreadsheetId: sid,
    range: `${config.sheets.certificates}!J${rowIndex}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [['TRUE']] },
  })
}

// ─── Promo codes ──────────────────────────────────────────────────────────────
// Аркуш «Promo codes»: A=Дата створення, B=Контакт, C=Знижка %, D=Термін дії[авто],
// E=Тип МК, F=Промокод, G=Використаний, H=Завершився термін[авто].

// Генерує складний для вгадування код: OS-XXXXXXXX (8 символів без неоднозначних)
export function generatePromoCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code = 'OS-'
  for (let i = 0; i < 8; i++) code += chars[crypto.randomInt(chars.length)]
  return code
}

// Записує новий промокод. Дати/термін/статуси рахуються формулами — не чіпаємо D,G,H.
export async function createPromoRecord(
  data: { contact: string; discountPercent: number; mkType: string; code: string },
  spreadsheetId?: string,
): Promise<void> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const now = formatDateSheet(new Date())
  const nextRow = await findNextRow(config.sheets.promo, config.dataRows.promo, sid)
  // A,B,C (пропускаємо D — автоформула)
  await sheets.spreadsheets.values.update({
    spreadsheetId: sid,
    range: `${config.sheets.promo}!A${nextRow}:C${nextRow}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [[now, data.contact, data.discountPercent]] },
  })
  // E,F (пропускаємо H — автоформула)
  await sheets.spreadsheets.values.update({
    spreadsheetId: sid,
    range: `${config.sheets.promo}!E${nextRow}:F${nextRow}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [[data.mkType, data.code]] },
  })
  // G = чекбокс «Використаний» = FALSE (не використаний). Ставимо перевірку даних
  // на цей рядок, щоб показувався чекбокс (у таблиці ІФ колонка вже типізована — ігноруємо помилку).
  try {
    const promoSheetId = await getSheetIdByName(config.sheets.promo, sid)
    if (promoSheetId !== null) {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: sid,
        requestBody: { requests: [{
          setDataValidation: {
            range: { sheetId: promoSheetId, startRowIndex: nextRow - 1, endRowIndex: nextRow, startColumnIndex: 6, endColumnIndex: 7 },
            rule: { condition: { type: 'BOOLEAN' }, strict: true, showCustomUi: true },
          },
        }] },
      })
    }
  } catch { /* ІФ — типізована колонка таблиці, чекбокс уже є */ }
  await sheets.spreadsheets.values.update({
    spreadsheetId: sid,
    range: `${config.sheets.promo}!G${nextRow}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [[false]] },
  }).catch(() => {})
}

export interface PromoInfo {
  rowIndex: number
  discountPercent: number
  mkType: string
}

function serialToDate(serial: number): Date {
  return new Date(Date.UTC(1899, 11, 30) + serial * 86400000)
}

export async function validatePromo(
  code: string,
  spreadsheetId?: string,
  requiredMkType?: string,
): Promise<{ valid: true; info: PromoInfo } | { valid: false; reason: string }> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  const startRow = config.dataRows.promo

  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sid,
    range: `${config.sheets.promo}!A${startRow}:H`,
    valueRenderOption: 'UNFORMATTED_VALUE',
  })

  const rows = (res.data.values ?? []) as unknown[][]
  const trimmed = code.trim().toUpperCase()

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const rowCode = String(row[5] ?? '').trim().toUpperCase() // F
    if (rowCode !== trimmed) continue

    // Використаний? (G)
    const used = row[6]
    if (used === true || String(used).toUpperCase() === 'TRUE') {
      return { valid: false, reason: 'Цей промокод вже використано' }
    }

    // Термін дії (D — серійна дата)
    const dueRaw = row[3]
    if (typeof dueRaw === 'number') {
      const due = serialToDate(dueRaw)
      // дійсний до кінця дня
      due.setUTCHours(23, 59, 59, 999)
      if (due.getTime() < Date.now()) {
        return { valid: false, reason: 'Термін дії промокоду закінчився' }
      }
    }

    // Тип МК (E). 'any'/'будь-який'/'усі' — діє на всі типи
    const rowType = String(row[4] ?? '').trim().toLowerCase()
    const isWildcard = rowType === '' || rowType.includes('any') ||
      rowType.includes('будь') || rowType.includes('усі') || rowType.includes('всі')
    if (requiredMkType && !isWildcard && !rowType.includes(requiredMkType.toLowerCase())) {
      return { valid: false, reason: 'Цей промокод не діє на цей тип майстер-класу' }
    }

    // Знижка (C): "10", "10%", 0.1 → 10
    let disc = parseFloat(String(row[2] ?? '').replace('%', '').trim())
    if (isNaN(disc) || disc <= 0) {
      return { valid: false, reason: 'Некоректна знижка у промокоді' }
    }
    if (disc < 1) disc = disc * 100 // якщо збережено як частку (0.1)
    if (disc > 100) disc = 100

    return {
      valid: true,
      info: { rowIndex: startRow + i, discountPercent: disc, mkType: rowType },
    }
  }

  return { valid: false, reason: 'Промокод не знайдено' }
}

export async function redeemPromo(rowIndex: number, spreadsheetId?: string): Promise<void> {
  const sid = spreadsheetId ?? config.spreadsheetId
  const sheets = getSheets()
  await sheets.spreadsheets.values.update({
    spreadsheetId: sid,
    range: `${config.sheets.promo}!G${rowIndex}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values: [['TRUE']] },
  })
}
