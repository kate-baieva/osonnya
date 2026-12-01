// Формат, зашитий у посилання на запис, яке виписує адмінка.
//
// Окремий файл, бо його імпортують і форма адмінки, і сторінка клієнта,
// і маршрут запису — а тягнути заради двох рядків `google-sheets.ts`
// у браузер не можна (збірка впаде на `Can't resolve 'fs'`).

/** 'mk' — індивідуальний МК і МК для своєї компанії, 'party' — дитяче свято */
export type MkLinkFormat = 'mk' | 'party'

export const MK_LINK_FORMATS: MkLinkFormat[] = ['mk', 'party']

export function isMkLinkFormat(value: unknown): value is MkLinkFormat {
  return value === 'mk' || value === 'party'
}
