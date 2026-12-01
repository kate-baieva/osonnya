// Формат «Дитяче свято» — святкування в студії з ліпленням.
//
// Живе окремим файлом з тієї ж причини, що й `mk-format.ts`: його імпортує
// форма в браузері, а разом із `google-sheets.ts` у клієнтський бандл заїхав
// би `googleapis` і збірка впала б на `Can't resolve 'fs'`.
//
// Чим цей формат відрізняється від індивідуального МК:
//   • рахується за дитину, діапазонами (3 → 750, 4–5 → 700, 6–10 → 650);
//   • триває 1,5 години, і можна докупити ще годину просто на святкування;
//   • випал і глазурування **не входять** — за кожен виріб платять окремо
//     за прайсом студії, і в застосунок ці гроші йдуть як послуга;
//   • оформлюється лише з адмінки: посилання генерує Кейт або майстриня.

/** Скільки дітей можна записати */
export const PARTY_MIN_CHILDREN = 3
export const PARTY_MAX_CHILDREN = 10

/** Вік, на який розрахований формат */
export const PARTY_AGE_FROM = 3
export const PARTY_AGE_TO = 13

/** Назва, яку бачить клієнт */
export const PARTY_TITLE = 'Дитяче свято в студії'

/** Підпис у розкладі й списках майстер-класів */
export const PARTY_TITLE_SHORT = 'Дитяче свято'

/** Скільки триває саме майстер-клас, без додаткової години */
export const PARTY_HOURS = 1.5

/**
 * Рядок в аркуші «Prices», з якого береться ціна за дитину.
 * Ціну ніколи не беремо з браузера — лише звідси, за цією назвою.
 */
export function partyPriceLabel(childrenCount: number): string {
  return `Дитяче свято на ${childrenCount} дітей`
}

/** Рядок в аркуші «Prices» з ціною додаткової години святкування */
export const PARTY_EXTRA_HOUR_LABEL = 'Додаткова година святкування'

/**
 * Що лягає в колонку «Comment» аркуша «MK Orders».
 * Це єдине місце, з якого майстриня дізнається, що це свято, скільком дітям
 * готувати місця і чи лишаються вони в студії ще на годину.
 */
export function partyComment(childrenCount: number, extraHour: boolean, orderReference: string): string {
  const extra = extraHour ? ' · +година святкування' : ''
  return `Дитяче свято · ${childrenCount} дітей${extra} · ${orderReference}`
}

/** Чи це запис на дитяче свято — за позначкою в «Comment» */
export function isPartyComment(comment: string): boolean {
  return String(comment ?? '').trim().startsWith('Дитяче свято ·')
}

/** Чи кількість дітей узагалі можлива для цього формату */
export function isPartyChildrenCount(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= PARTY_MIN_CHILDREN
    && value <= PARTY_MAX_CHILDREN
}
