// Формат «МК 1+1» — груповий майстер-клас для дорослого з дитиною.
//
// Живе окремим файлом з тієї ж причини, що й `service-categories.ts`:
// його імпортує форма запису в браузері, і якби ці константи лежали
// в `google-sheets.ts`, у клієнтський бандл заїхав би `googleapis`,
// а збірка впала б на `Can't resolve 'fs'`.
//
// Чим цей формат відрізняється від звичайного групового:
//   • один запис — це завжди двоє, дорослий і дитина, тобто два місця з восьми;
//   • сума фіксована (не ціна за особу × кількість) і залежить від того,
//     ліплять один виріб на двох чи два окремі;
//   • оплата повна, без доплати в студії;
//   • записатись можна лише на слот, позначений у розкладі як 1+1,
//     і навпаки — на звичайний груповий слот парою 1+1 записатись не можна.

/** Скільки місць займає один запис 1+1 */
export const PAIR_SEATS = 2

/** Вік дитини, на який розрахований формат */
export const PAIR_AGE_FROM = 5
export const PAIR_AGE_TO = 13

/** Назва, яку бачить клієнт */
export const PAIR_TITLE = 'Майстер-клас 1+1 · дорослий + дитина'

/** Що саме ліплять: один виріб на двох чи два окремі */
export type PairPieces = 'one' | 'two'

export const PAIR_PIECES: PairPieces[] = ['one', 'two']

export function isPairPieces(value: unknown): value is PairPieces {
  return value === 'one' || value === 'two'
}

/**
 * Рядок в аркуші «Prices», з якого береться ціна.
 * Ціну ніколи не беремо з браузера — лише звідси, за цією назвою.
 */
export function pairPriceLabel(pieces: PairPieces): string {
  return pieces === 'one' ? 'МК 1+1 один виріб' : 'МК 1+1 два вироби'
}

/** Людиночитна назва варіанта — для екранів, підсумку й листа */
export function pairPiecesLabel(pieces: PairPieces): string {
  return pieces === 'one' ? 'один виріб на двох' : 'два окремі вироби'
}

/**
 * Що лягає в колонку «Comment» аркуша «MK Orders».
 * Це єдине місце, з якого майстриня дізнається, скільки виробів ліпити,
 * тож позначка стоїть на початку рядка, перед службовим номером замовлення.
 */
export function pairComment(pieces: PairPieces, orderReference: string): string {
  return `1+1 · ${pairPiecesLabel(pieces)} · ${orderReference}`
}

/** Чи це запис у форматі 1+1 — за позначкою в «Comment» */
export function isPairComment(comment: string): boolean {
  return String(comment ?? '').trim().startsWith('1+1 ·')
}

/**
 * Чи слот у розкладі позначений як 1+1.
 * Перевіряє текст колонки «Type» аркуша «Group MKs».
 */
export function isPairType(value: string): boolean {
  return String(value ?? '').includes('1+1')
}
