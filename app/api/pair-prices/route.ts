import { NextResponse } from 'next/server'
import { getPairPrices } from '@/lib/google-sheets'
import { getSpreadsheetId } from '@/lib/studios'
import { pairPriceLabel, type PairPieces } from '@/lib/mk-format'

export const dynamic = 'force-dynamic'

// Ціни формату 1+1 для сторінки запису. Форма показує їх біля радіокнопок,
// але платить людина не за цими числами: суму маршрут запису рахує сам,
// з того самого аркуша. Тут вони лише для того, щоб було видно вартість.
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const studio = searchParams.get('studio') ?? 'sumy'
  try {
    const rows = await getPairPrices(getSpreadsheetId(studio))
    const byLabel = (pieces: PairPieces) => {
      const label = pairPriceLabel(pieces).toLowerCase()
      const entry = rows.find((r) => r.label.trim().toLowerCase() === label)
      return entry ? { weekday: entry.priceWeekday, weekend: entry.priceWeekend } : null
    }
    return NextResponse.json({ one: byLabel('one'), two: byLabel('two') })
  } catch (e) {
    console.error('[GET /api/pair-prices]', e)
    return NextResponse.json({ error: 'Не вдалося завантажити ціни' }, { status: 500 })
  }
}
