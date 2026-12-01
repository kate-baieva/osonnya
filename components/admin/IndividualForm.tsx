'use client'

import { useCallback, useEffect, useState } from 'react'
import type { IndividualPrice } from '@/lib/google-sheets'
import { STUDIOS } from '@/lib/studios'
import CopyButton from '../CopyButton'
import StudioSwitch from '../StudioSwitch'
import { MK_LINK_FORMATS, type MkLinkFormat } from '@/lib/mk-link'
import { PARTY_MIN_CHILDREN, PARTY_MAX_CHILDREN } from '@/lib/mk-party'
import ui from '../ui.module.css'

function isWeekend(dateStr: string): boolean {
  const [y, m, d] = dateStr.split('-').map(Number)
  const day = new Date(y, m - 1, d).getDay()
  return day === 0 || day === 6
}

function formatDateLabel(value: string): string {
  if (!value) return ''
  const [y, m, d] = value.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('uk-UA', {
    weekday: 'long', day: 'numeric', month: 'long',
  })
}

export default function IndividualForm() {
  const [origin, setOrigin] = useState('')
  useEffect(() => setOrigin(window.location.origin), [])

  const today = new Date().toISOString().split('T')[0]

  const [studioId, setStudioId] = useState('sumy')
  // Формат вибирається тут, бо від нього залежить, з яких рядків аркуша
  // береться ціна і що побачить людина за посиланням
  const [format, setFormat] = useState<MkLinkFormat>('mk')
  const [prices, setPrices] = useState<IndividualPrice[]>([])
  const [extraHour, setExtraHour] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [date, setDate] = useState('')
  const [time, setTime] = useState('')
  const [peopleCount, setPeopleCount] = useState(2)
  const [link, setLink] = useState<string | null>(null)

  const studio = STUDIOS[studioId]
  const isParty = format === 'party'

  useEffect(() => {
    setLoading(true)
    setLink(null)
    const url = isParty
      ? `/api/party-prices?studio=${studioId}`
      : `/api/individual-prices?studio=${studioId}`
    fetch(url)
      .then((r) => r.json())
      .then((data: IndividualPrice[] | { prices: IndividualPrice[]; extraHour: number | null }) => {
        const list = Array.isArray(data) ? data : data.prices
        if (!Array.isArray(list)) return
        setPrices(list)
        setExtraHour(Array.isArray(data) ? null : data.extraHour)
        if (list.length > 0) setPeopleCount(list[0].peopleCount)
      })
      .finally(() => setLoading(false))
  }, [studioId, isParty])

  const priceEntry = prices.find((p) => p.peopleCount === peopleCount)
  const weekend = date ? isWeekend(date) : false
  const totalPrice = priceEntry
    ? (weekend && priceEntry.priceWeekend != null ? priceEntry.priceWeekend : priceEntry.priceWeekday)
    : null

  const counts = prices.map((p) => p.peopleCount)
  const minCount = counts[0] ?? 2
  const maxCount = counts[counts.length - 1] ?? 10

  const changeCount = useCallback((delta: number) => {
    setPeopleCount((prev) => {
      const next = prev + delta
      if (counts.includes(next)) return next
      const sorted = [...counts].sort((a, b) => Math.abs(a - next) - Math.abs(b - next))
      return sorted[0] ?? prev
    })
    setLink(null)
  }, [counts])

  const generate = () => {
    if (!totalPrice) return
    const payload = { studio: studioId, date, time, peopleCount, totalPrice, format }
    const encoded = btoa(JSON.stringify(payload))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    setLink(`${origin}${studio.basePath}/individual?d=${encoded}`)
  }

  const hasWeekendPrices = prices.some((p) => p.priceWeekend != null)
  const canGenerate = date.length > 0 && time.length > 0 && totalPrice !== null

  return (
    <>
      <StudioSwitch value={studioId} onChange={(id) => { setStudioId(id); setLink(null) }} />

      <section className={ui.card}>
        <h2 className={ui.cardTitle}>Створити посилання для запису</h2>
        <p className={ui.cardDesc}>
          Вартість підтягується з таблиці цін — застосунок рахує її сам, у посиланні суми немає
        </p>

        <div className={ui.field} style={{ marginBottom: 14 }}>
          <label className={ui.label}>Формат</label>
          <div className={ui.segmented} style={{ marginBottom: 0 }}>
            {MK_LINK_FORMATS.map((value) => (
              <button
                key={value}
                type="button"
                className={`${ui.segment} ${format === value ? ui.segmentActive : ''}`}
                onClick={() => { setFormat(value); setLink(null) }}
              >
                {value === 'party' ? 'Дитяче свято' : 'Майстер-клас'}
              </button>
            ))}
          </div>
          <span className={ui.fieldNote}>
            {isParty
              ? `1,5 години ліплення, ${PARTY_MIN_CHILDREN}–${PARTY_MAX_CHILDREN} дітей. `
                + 'Випал і глазурування — окремо, після свята. '
                + 'Додаткову годину святкування людина обирає сама на сторінці оплати.'
              : 'Ціна за учасника × кількість. Передоплата 700 грн, решта в студії.'}
          </span>
        </div>

        {loading ? (
          <p className={ui.empty}>Завантаження цін…</p>
        ) : (
          <>
            <div className={ui.formGrid}>
              <div className={ui.field}>
                <label className={ui.label}>Дата</label>
                <input
                  className={ui.input} type="date" min={today} value={date}
                  onChange={(e) => { setDate(e.target.value); setLink(null) }}
                />
              </div>
              <div className={ui.field}>
                <label className={ui.label}>Час</label>
                <input
                  className={ui.input} type="time" value={time}
                  onChange={(e) => { setTime(e.target.value); setLink(null) }}
                />
              </div>

              <div className={`${ui.field} ${ui.fieldWide}`}>
                <label className={ui.label}>{isParty ? 'Кількість дітей' : 'Кількість учасників'}</label>
                <div className={ui.stepper}>
                  <button
                    type="button" className={ui.stepBtn}
                    disabled={peopleCount <= minCount}
                    onClick={() => changeCount(-1)}
                  >−</button>
                  <span className={ui.stepVal}>{peopleCount}</span>
                  <button
                    type="button" className={ui.stepBtn}
                    disabled={peopleCount >= maxCount}
                    onClick={() => changeCount(1)}
                  >+</button>
                  {priceEntry && <span className={ui.sub}>{priceEntry.label}</span>}
                </div>
              </div>
            </div>

            <div className={ui.summary}>
              <span className={ui.summaryLabel}>
                Вартість
                {date && ` · ${formatDateLabel(date)}`}
                {date && hasWeekendPrices && (weekend ? ' · вихідний' : ' · будній день')}
              </span>
              <span className={ui.summaryValue}>
                {totalPrice !== null ? `${totalPrice.toLocaleString('uk-UA')} грн` : '—'}
              </span>
            </div>

            {priceEntry?.pricePerPerson != null && (
              <p className={ui.fieldNote} style={{ marginTop: 8 }}>
                {peopleCount} × {priceEntry.pricePerPerson.toLocaleString('uk-UA')} грн
                {isParty && extraHour != null
                  && ` · додаткова година ${extraHour.toLocaleString('uk-UA')} грн, якщо людина її обере`}
              </p>
            )}

            <button
              type="button"
              className={`${ui.btn} ${ui.btnPrimary}`}
              disabled={!canGenerate}
              onClick={generate}
            >
              Згенерувати посилання
            </button>

            {link && (
              <div className={ui.resultBox}>
                <p className={ui.resultLabel}>Посилання для клієнта:</p>
                <div className={ui.linkRow}>
                  <span className={ui.linkText}>{link}</span>
                  <CopyButton text={link} />
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </>
  )
}
