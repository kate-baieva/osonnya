export interface StudioInfo {
  id: string
  name: string
  city: string
  cityLocative: string // місцевий відмінок: 'Сумах' / 'Івано-Франківську'
  address: string
  instagramHandle: string
  instagramHighlightsUrl: string
  /**
   * Ціна групового МК за особу. Живе тут, а не в аркуші «Prices»:
   * сторінка запису показує її в браузері, а `/api/register` рахує по ній суму.
   * У «Prices» рядок «Груповий МК» теж є — з нього беруться сертифікати,
   * тож при зміні ціни правити треба **обидва місця**.
   */
  pricePerPerson: number
  basePath: string    // '/sumy' або '/if'
  successPath: string // '/sumy/success' або '/if/success'
}

export const STUDIOS: Record<string, StudioInfo> = {
  sumy: {
    id: 'sumy',
    name: 'Осоння Суми',
    city: 'Суми',
    cityLocative: 'Сумах',
    address: 'проспект Свободи, 14',
    instagramHandle: '@osonnya.ceramics',
    instagramHighlightsUrl: 'https://www.instagram.com/stories/highlights/18321951592248393/',
    pricePerPerson: 650,
    basePath: '/sumy',
    successPath: '/sumy/success',
  },
  if: {
    id: 'if',
    name: 'Осоння Івано-Франківськ',
    city: 'Івано-Франківськ',
    cityLocative: 'Івано-Франківську',
    address: 'вулиця Національної гвардії, 14Ю (ЖК "Паркове містечко")',
    instagramHandle: '@osonnya.ceramics.if',
    instagramHighlightsUrl: 'https://www.instagram.com/osonnya.ceramics.if/',
    pricePerPerson: 900, // з 01.12.2026, було 700
    basePath: '/if',
    successPath: '/if/success',
  },
}

export function getStudio(studioId: string): StudioInfo | null {
  return STUDIOS[studioId] ?? null
}

/** Повертає spreadsheetId для студії. Тільки для серверного коду. */
export function getSpreadsheetId(studioId: string): string {
  if (studioId === 'if') return process.env.GOOGLE_SPREADSHEET_ID_IF!
  return process.env.GOOGLE_SPREADSHEET_ID!
}
