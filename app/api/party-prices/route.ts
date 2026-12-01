import { NextResponse } from 'next/server'
import { getPartyPrices, getExtraHourPrice } from '@/lib/google-sheets'
import { getSpreadsheetId } from '@/lib/studios'

export const dynamic = 'force-dynamic'

// Ціни дитячого свята для адмінки й сторінки запису. Платить людина не за
// цими числами: суму маршрут запису рахує сам, із того самого аркуша. Тут
// вони лише для того, щоб було видно вартість і з чого вона складається.
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const studio = searchParams.get('studio') ?? 'sumy'
  try {
    const spreadsheetId = getSpreadsheetId(studio)
    const [prices, extraHour] = await Promise.all([
      getPartyPrices(spreadsheetId),
      getExtraHourPrice(spreadsheetId),
    ])
    return NextResponse.json({ prices, extraHour })
  } catch (e) {
    console.error('[GET /api/party-prices]', e)
    return NextResponse.json({ error: 'Не вдалося завантажити ціни' }, { status: 500 })
  }
}
