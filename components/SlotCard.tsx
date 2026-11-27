'use client'

import type { Slot } from '@/types'
import { PAIR_AGE_FROM, PAIR_AGE_TO, PAIR_SEATS } from '@/lib/mk-format'
import styles from './SlotCard.module.css'

const DURATION_MINUTES = 150 // 2.5 години

function formatDate(dateStr: string): string {
  const [year, month, day] = dateStr.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  return date.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', year: 'numeric' })
}

function addMinutes(time: string, minutes: number): string {
  const [h, m] = time.split(':').map(Number)
  const total = h * 60 + m + minutes
  const hh = String(Math.floor(total / 60) % 24).padStart(2, '0')
  const mm = String(total % 60).padStart(2, '0')
  return `${hh}:${mm}`
}

interface Props {
  slot: Slot
  selected: boolean
  onSelect: (id: string) => void
}

function pluralPairs(n: number): string {
  if (n === 1) return 'пара'
  if (n >= 2 && n <= 4) return 'пари'
  return 'пар'
}

export default function SlotCard({ slot, selected, onSelect }: Props) {
  const isPair = slot.format === 'pair'
  // Місця рахуються однаково, але на 1+1 людині зрозуміліші пари:
  // один запис там завжди займає два місця
  const freePairs = Math.floor(slot.spotsRemaining / PAIR_SEATS)
  const allPairs = Math.floor(slot.capacity / PAIR_SEATS)

  return (
    <button
      type="button"
      className={[
        styles.card,
        isPair ? styles.pairCard : '',
        selected ? styles.selected : '',
      ].filter(Boolean).join(' ')}
      onClick={() => onSelect(slot.id)}
      aria-pressed={selected}
    >
      {isPair
        ? <span className={styles.pairBadge}>1+1 · дорослий + дитина</span>
        : <span className={styles.ageChip}>від 14 років</span>}
      {slot.title && <div className={styles.title}>{slot.title}</div>}
      <div className={styles.date}>{formatDate(slot.date)}</div>
      <div className={styles.time}>
        {slot.time} – {addMinutes(slot.time, DURATION_MINUTES)}
      </div>
      {isPair ? (
        <>
          <div className={styles.spots}>
            Вільно {freePairs} {pluralPairs(freePairs)} із {allPairs}
          </div>
          <span className={styles.pairAge}>
            Тільки з дитиною {PAIR_AGE_FROM}–{PAIR_AGE_TO} років
          </span>
        </>
      ) : (
        <div className={styles.spots}>
          {slot.spotsRemaining === 1
            ? 'Залишилось 1 місце'
            : `Вільних місць: ${slot.spotsRemaining}`}
        </div>
      )}
    </button>
  )
}
