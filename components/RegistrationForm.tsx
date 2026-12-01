'use client'

import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { formSchema } from '@/lib/validation'
import type { Slot } from '@/types'
import {
  PAIR_AGE_FROM, PAIR_AGE_TO, PAIR_SEATS, pairPiecesLabel, type PairPieces,
} from '@/lib/mk-format'
import styles from './RegistrationForm.module.css'

// Схема групової форми: базові поля + email та підписка на розсилку
const groupFormSchema = formSchema.extend({
  email: z.string().min(1, 'Введіть email').email('Введіть коректний email'),
  newsletter: z.boolean().optional(),
  // Пункт 8 Правил безпеки: онлайн ознайомлення підтверджується саме
  // відміткою у формі запису, тож без неї запис неможливий
  safetyRules: z.boolean()
    .refine((value) => value, 'Підтвердіть ознайомлення з Правилами безпеки'),
})
type GroupFormInput = z.infer<typeof groupFormSchema>

interface CertValidation {
  status: 'idle' | 'checking' | 'valid' | 'invalid'
  peopleCount?: number
  expiresAt?: string
  reason?: string
}

const MK_NAME = 'Груповий майстер-клас з ліплення з глини'

function isWeekendDate(dateStr: string): boolean {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dow = new Date(y, m - 1, d).getDay()
  return dow === 0 || dow === 6
}

function pluralUchasnyk(n: number): string {
  if (n % 10 === 1 && n % 100 !== 11) return 'учасник'
  if (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20)) return 'учасники'
  return 'учасників'
}

interface PairPrice { weekday: number; weekend: number | null }

interface Props {
  selectedSlot: Slot | null
  studioId: string
  pricePerPerson: number
  onSuccess: () => void
}

export default function RegistrationForm({ selectedSlot, studioId, pricePerPerson, onSuccess }: Props) {
  const [serverError, setServerError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [payMethod, setPayMethod] = useState<'card' | 'certificate'>('card')
  const [certCode, setCertCode] = useState('')
  const [certVal, setCertVal] = useState<CertValidation>({ status: 'idle' })
  // Промокод (лише для оплати карткою)
  const [promoCode, setPromoCode] = useState('')
  const [promoStatus, setPromoStatus] = useState<'idle' | 'checking' | 'valid' | 'invalid'>('idle')
  const [promoDiscount, setPromoDiscount] = useState(0)
  const [promoError, setPromoError] = useState('')
  // Формат 1+1: що ліплять і підтвердження, що запис саме з дитиною
  const [pieces, setPieces] = useState<PairPieces>('one')
  const [pairConfirm, setPairConfirm] = useState(false)
  const [pairPrices, setPairPrices] = useState<{ one: PairPrice | null; two: PairPrice | null } | null>(null)

  const isPair = selectedSlot?.format === 'pair'

  const {
    register,
    handleSubmit,
    formState: { errors },
    watch,
    reset,
  } = useForm<GroupFormInput>({
    resolver: zodResolver(groupFormSchema),
    defaultValues: { peopleCount: 1, newsletter: false, safetyRules: false },
  })

  const peopleCount = watch('peopleCount') || 1
  const safetyRules = watch('safetyRules')

  // Ціни 1+1 тягнемо лише тоді, коли обрано слот цього формату
  useEffect(() => {
    if (!isPair || pairPrices) return
    fetch(`/api/pair-prices?studio=${studioId}`)
      .then((r) => r.json())
      .then((data) => { if (data && !data.error) setPairPrices(data) })
      .catch(() => { /* ціну все одно рахує сервер; покажемо прочерк */ })
  }, [isPair, pairPrices, studioId])

  // Вартість 1+1 — фіксована сума за пару, а не ціна за особу × кількість.
  // Це тільки для показу: платить людина за сумою, яку рахує маршрут запису.
  const pairWeekend = selectedSlot ? isWeekendDate(selectedSlot.date) : false
  const pairEntry = pairPrices ? pairPrices[pieces] : null
  const pairPrice = pairEntry
    ? (pairWeekend && pairEntry.weekend != null ? pairEntry.weekend : pairEntry.weekday)
    : null
  const certCovers  = certVal.status === 'valid' ? (certVal.peopleCount ?? 0) : 0
  const extraCount  = certCovers > 0 ? Math.max(0, peopleCount - certCovers) : 0
  const isMixed     = certVal.status === 'valid' && extraCount > 0

  const checkCertificate = async () => {
    if (!certCode.trim()) return
    setCertVal({ status: 'checking' })
    try {
      const res = await fetch('/api/validate-certificate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: certCode.trim(), studio: studioId }),
      })
      const json = await res.json()
      if (!res.ok || json.error) {
        setCertVal({ status: 'invalid', reason: json.error ?? 'Помилка перевірки' })
        return
      }
      if (!json.valid) {
        setCertVal({ status: 'invalid', reason: json.reason })
        return
      }
      setCertVal({ status: 'valid', peopleCount: json.peopleCount, expiresAt: json.expiresAt })
    } catch {
      setCertVal({ status: 'invalid', reason: 'Немає з\'єднання. Спробуйте ще раз.' })
    }
  }

  const checkPromo = async () => {
    if (!promoCode.trim()) return
    setPromoStatus('checking')
    setPromoError('')
    try {
      const res = await fetch('/api/validate-promo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: promoCode.trim(), studio: studioId, mkType: 'group' }),
      })
      const json = await res.json()
      if (!res.ok || json.error) { setPromoStatus('invalid'); setPromoError(json.error ?? 'Помилка перевірки'); return }
      if (!json.valid) { setPromoStatus('invalid'); setPromoError(json.reason); return }
      setPromoStatus('valid')
      setPromoDiscount(json.discountPercent)
    } catch {
      setPromoStatus('invalid')
      setPromoError('Немає з\'єднання. Спробуйте ще раз.')
    }
  }

  const switchPayMethod = (method: 'card' | 'certificate') => {
    setPayMethod(method)
    setCertVal({ status: 'idle' })
    setCertCode('')
    setServerError(null)
    // скидаємо промокод при переході на сертифікат
    if (method === 'certificate') {
      setPromoCode(''); setPromoStatus('idle'); setPromoDiscount(0); setPromoError('')
    }
  }

  const onSubmit = async (data: GroupFormInput) => {
    if (!selectedSlot) return

    // ── Формат 1+1 ──────────────────────────────────────────────────────
    // Своя, коротша гілка: кількість фіксована, сертифіката на цей формат
    // немає, оплата завжди повна й карткою. Промокод — той самий, що й на
    // груповий МК.
    if (isPair) {
      if (!pairConfirm) {
        setServerError(`Підтвердіть, що записуєтесь разом із дитиною ${PAIR_AGE_FROM}–${PAIR_AGE_TO} років`)
        return
      }
      setServerError(null)
      setSubmitting(true)
      try {
        const res = await fetch('/api/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...data,
            peopleCount: PAIR_SEATS,
            slotId: selectedSlot.id,
            studio: studioId,
            pairPieces: pieces,
            ...(promoStatus === 'valid' ? { promoCode: promoCode.trim() } : {}),
          }),
        })
        const json = await res.json()
        if (!res.ok) {
          setServerError(json.error ?? 'Сталася помилка. Спробуйте ще раз.')
          return
        }
        if (json.paymentUrl) {
          window.location.href = json.paymentUrl
          return
        }
        reset()
        onSuccess()
      } catch {
        setServerError('Немає з\'єднання з інтернетом. Перевірте з\'єднання і спробуйте ще раз.')
      } finally {
        setSubmitting(false)
      }
      return
    }

    if (payMethod === 'certificate') {
      if (certVal.status !== 'valid') {
        setServerError('Спочатку перевірте код сертифікату')
        return
      }
      if (certVal.peopleCount !== undefined && certVal.peopleCount < data.peopleCount) {
        if (!isMixed) {
          setServerError(`Сертифікат розрахований на ${certVal.peopleCount} учасн., а ви вказали ${data.peopleCount}`)
          return
        }
      }
    }

    setServerError(null)
    setSubmitting(true)

    try {
      const body: Record<string, unknown> = { ...data, slotId: selectedSlot.id, studio: studioId }
      if (payMethod === 'certificate') body.certificateCode = certCode.trim()
      if (payMethod === 'card' && promoStatus === 'valid') body.promoCode = promoCode.trim()

      const res = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json()

      if (!res.ok) {
        setServerError(json.error ?? 'Сталася помилка. Спробуйте ще раз.')
        return
      }

      if (json.paymentUrl) {
        window.location.href = json.paymentUrl
        return
      }

      reset()
      setCertCode('')
      setCertVal({ status: 'idle' })
      onSuccess()
    } catch {
      setServerError('Немає з\'єднання з інтернетом. Перевірте з\'єднання і спробуйте ще раз.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form className={styles.form} onSubmit={handleSubmit(onSubmit)} noValidate>
      {/* Формат 1+1: умова участі, а не оформлення — тому янтарний блок
          угорі форми, ще до полів, і ще одна галочка нижче. Людина, яка
          прийшла за звичайним груповим МК, має розвернутись тут. */}
      {isPair && (
        <>
          <div className={styles.pairNotice}>
            <p className={styles.pairNoticeTitle}>Майстер-клас у форматі 1+1</p>
            <p className={styles.pairNoticeText}>
              Один запис — це <strong>запис двох учасників: дорослий і дитина{' '}
              {PAIR_AGE_FROM}–{PAIR_AGE_TO} років</strong>.
            </p>
            <p className={styles.pairNoticeText}>
              Якщо ви хочете на звичайний груповий майстер-клас для дорослих (14+) —
              оберіть, будь ласка, іншу дату зі списку.
            </p>
          </div>

          <div className={styles.field}>
            <label>Що ліпите</label>
            <div className={styles.pairOptions}>
              {(['one', 'two'] as PairPieces[]).map((value) => {
                const entry = pairPrices ? pairPrices[value] : null
                const price = entry
                  ? (pairWeekend && entry.weekend != null ? entry.weekend : entry.weekday)
                  : null
                return (
                  <button
                    key={value}
                    type="button"
                    className={`${styles.pairOption} ${pieces === value ? styles.pairOptionActive : ''}`}
                    onClick={() => setPieces(value)}
                    aria-pressed={pieces === value}
                  >
                    <span className={styles.pairRadio} />
                    <span className={styles.pairOptionBody}>
                      <span className={styles.pairOptionHead}>
                        <span className={styles.pairOptionName}>
                          {value === 'one' ? 'Один виріб на двох' : 'Два окремі вироби'}
                        </span>
                        <span className={styles.pairOptionPrice}>
                          {price !== null ? `${price.toLocaleString('uk-UA')} грн` : '—'}
                        </span>
                      </span>
                      <span className={styles.pairOptionDesc}>
                        {value === 'one'
                          ? 'Ліпите разом один виріб простої форми — тарілку, чашку тощо. Можна ліпити й окремі вироби, але в піч на випал піде тільки один.'
                          : 'Створення та випали з глазуруванням двох окремих повноцінних виробів.'}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
            <span className={styles.hint}>
              Розміри виробів такі самі, як на звичайному груповому МК:
              виріб до 25 см або два вироби до 10 см.
            </span>
          </div>
        </>
      )}

      <div className={styles.row}>
        <div className={styles.field}>
          <label htmlFor="name">Ім'я</label>
          <input
            id="name" type="text" placeholder="Олена"
            {...register('name')}
            className={errors.name ? styles.inputError : ''}
          />
          {errors.name && <span className={styles.error}>{errors.name.message}</span>}
        </div>

        <div className={styles.field}>
          <label htmlFor="surname">Прізвище</label>
          <input
            id="surname" type="text" placeholder="Коваль"
            {...register('surname')}
            className={errors.surname ? styles.inputError : ''}
          />
          {errors.surname && <span className={styles.error}>{errors.surname.message}</span>}
        </div>
      </div>

      <div className={styles.field}>
        <label htmlFor="phone">Номер телефону</label>
        <input
          id="phone" type="tel" placeholder="0501234567"
          {...register('phone')}
          className={errors.phone ? styles.inputError : ''}
        />
        {errors.phone && <span className={styles.error}>{errors.phone.message}</span>}
      </div>

      <div className={styles.field}>
        <label htmlFor="instagram">Instagram</label>
        <input
          id="instagram" type="text" placeholder="@username або посилання"
          {...register('instagram')}
          className={errors.instagram ? styles.inputError : ''}
        />
        {errors.instagram && <span className={styles.error}>{errors.instagram.message}</span>}
      </div>

      <div className={styles.field}>
        <label htmlFor="email">Email</label>
        <input
          id="email" type="email" placeholder="example@email.com"
          {...register('email')}
          className={errors.email ? styles.inputError : ''}
        />
        {errors.email && <span className={styles.error}>{errors.email.message}</span>}
      </div>

      <label className={styles.checkboxRow}>
        <input type="checkbox" {...register('newsletter')} />
        <span>Хочу підписатись на розсилку оновлень та пропозицій від Осоння</span>
      </label>

      <label className={styles.checkboxRow}>
        <input type="checkbox" {...register('safetyRules')} />
        <span>
          Я ознайомлений(а) з{' '}
          <a href="/air-raid-rules" target="_blank" rel="noopener noreferrer"
            className={styles.inlineLink}>
            Правилами безпеки під час повітряної тривоги
          </a>
        </span>
      </label>
      {errors.safetyRules && <span className={styles.error}>{errors.safetyRules.message}</span>}

      {isPair && (
        <label className={styles.checkboxRow}>
          <input
            type="checkbox"
            checked={pairConfirm}
            onChange={(e) => { setPairConfirm(e.target.checked); setServerError(null) }}
          />
          <span>
            Підтверджую, що записуюсь разом із дитиною {PAIR_AGE_FROM}–{PAIR_AGE_TO} років
          </span>
        </label>
      )}

      {/* На 1+1 кількість не вибирають: запис завжди на двох */}
      {isPair ? (
        <div className={styles.pairSeats}>
          <span className={styles.pairSeatsLabel}>Кількість місць</span>
          <span className={styles.pairSeatsValue}>2 — дорослий і дитина</span>
        </div>
      ) : (
      <div className={styles.field}>
        <label htmlFor="peopleCount">Кількість людей</label>
        <input
          id="peopleCount" type="number" min={1}
          max={selectedSlot?.spotsRemaining ?? 20}
          {...register('peopleCount', { valueAsNumber: true })}
          className={errors.peopleCount ? styles.inputError : ''}
          onChange={() => { if (certVal.status === 'valid') setCertVal({ status: 'idle' }) }}
        />
        {errors.peopleCount && <span className={styles.error}>{errors.peopleCount.message}</span>}
        {selectedSlot && (
          <span className={styles.hint}>
            Вільних місць: {selectedSlot.spotsRemaining} · майстер-клас для учасників від 14 років
          </span>
        )}
      </div>
      )}

      {/* Вибір способу оплати. На 1+1 його немає: сертифікат на цей формат
          поки не продається — «на 2 особи» плутався б із Парним МК. */}
      {!isPair && (
      <div className={styles.field}>
        <label>Спосіб оплати</label>
        <div className={styles.payToggle}>
          <button
            type="button"
            className={`${styles.toggleBtn} ${payMethod === 'card' ? styles.toggleBtnActive : ''}`}
            onClick={() => switchPayMethod('card')}
          >
            Карткою
          </button>
          <button
            type="button"
            className={`${styles.toggleBtn} ${payMethod === 'certificate' ? styles.toggleBtnActive : ''}`}
            onClick={() => switchPayMethod('certificate')}
          >
            Сертифікат
          </button>
        </div>
      </div>
      )}

      {/* Промокод — для оплати карткою, 1+1 теж: знижка на груповий МК
          діє і на цей формат */}
      {(isPair || payMethod === 'card') && (
        <div className={styles.certBlock}>
          <label htmlFor="promoCode" className={styles.certLabel}>Промокод (за наявності)</label>
          <div className={styles.certRow}>
            <input
              id="promoCode" type="text" placeholder="Введіть промокод"
              value={promoCode}
              onChange={(e) => { setPromoCode(e.target.value); setPromoStatus('idle'); setPromoError(''); setPromoDiscount(0) }}
              className={`${styles.certInput} ${
                promoStatus === 'valid' ? styles.certInputValid :
                promoStatus === 'invalid' ? styles.certInputInvalid : ''
              }`}
            />
            <button
              type="button" className={styles.certCheckBtn}
              onClick={checkPromo}
              disabled={!promoCode.trim() || promoStatus === 'checking'}
            >
              {promoStatus === 'checking' ? '…' : 'Застосувати'}
            </button>
          </div>
          {promoStatus === 'valid' && (
            <p className={styles.certValid}>✓ Промокод застосовано · знижка {promoDiscount}%</p>
          )}
          {promoStatus === 'invalid' && (
            <p className={styles.certInvalid}>{promoError}</p>
          )}
        </div>
      )}

      {/* Блок сертифікату */}
      {!isPair && payMethod === 'certificate' && (
        <div className={styles.certBlock}>
          <label htmlFor="certCode" className={styles.certLabel}>Код сертифікату</label>
          <div className={styles.certRow}>
            <input
              id="certCode" type="text" placeholder="Введіть номер сертифікату"
              value={certCode}
              onChange={(e) => { setCertCode(e.target.value); setCertVal({ status: 'idle' }) }}
              className={`${styles.certInput} ${
                certVal.status === 'valid' ? styles.certInputValid :
                certVal.status === 'invalid' ? styles.certInputInvalid : ''
              }`}
            />
            <button
              type="button" className={styles.certCheckBtn}
              onClick={checkCertificate}
              disabled={!certCode.trim() || certVal.status === 'checking'}
            >
              {certVal.status === 'checking' ? '…' : 'Перевірити'}
            </button>
          </div>

          {certVal.status === 'valid' && !isMixed && (
            <p className={styles.certValid}>
              ✓ Сертифікат дійсний · {certVal.peopleCount}{' '}
              {certVal.peopleCount === 1 ? 'учасник' : 'учасники/ків'} ·{' '}
              діє до {new Date(certVal.expiresAt!).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', year: 'numeric' })}
            </p>
          )}

          {certVal.status === 'valid' && isMixed && (
            <div className={styles.certMixed}>
              <p>
                Сертифікат {certCode} діє до{' '}
                {new Date(certVal.expiresAt!).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', year: 'numeric' })}{' '}
                та покриває {certVal.peopleCount}{' '}
                {certVal.peopleCount === 1 ? 'учасника' : 'учасників'}.
              </p>
            </div>
          )}

          {certVal.status === 'invalid' && (
            <p className={styles.certInvalid}>{certVal.reason}</p>
          )}
        </div>
      )}

      {/* Підсумок «До сплати» — формат 1+1: фіксована сума за пару */}
      {selectedSlot && isPair && (
        <div className={styles.paySummary}>
          <span className={styles.paySummaryTitle}>До сплати</span>
          <div className={styles.payLine}>
            <span className={styles.payLineText}>
              Майстер-клас 1+1, {pairPiecesLabel(pieces)}
            </span>
            <span className={styles.payLineSum}>
              {pairPrice !== null ? `${pairPrice.toLocaleString('uk-UA')} грн` : '—'}
            </span>
          </div>
          {pairPrice !== null && promoStatus === 'valid' && promoDiscount > 0 && (
            <div className={styles.payLine}>
              <span className={styles.payLineText}>Знижка за промокодом · {promoDiscount}%</span>
              <span className={styles.payLineSum}>
                {Math.round(pairPrice * (1 - promoDiscount / 100)).toLocaleString('uk-UA')} грн
              </span>
            </div>
          )}
          <p className={styles.pairPayNote}>
            <strong>Повна оплата під час запису.</strong> Доплачувати в студії не потрібно.
          </p>
        </div>
      )}

      {/* Підсумок «До сплати» */}
      {selectedSlot && !isPair && (payMethod === 'card' || certVal.status === 'valid') && (
        <div className={styles.paySummary}>
          <span className={styles.paySummaryTitle}>До сплати</span>

          {/* Оплата карткою — повна сума (зі знижкою, якщо є промокод) */}
          {payMethod === 'card' && (() => {
            const full = peopleCount * pricePerPerson
            const discounted = promoStatus === 'valid'
              ? Math.round(full * (1 - promoDiscount / 100))
              : full
            return (
              <>
                <div className={styles.payLine}>
                  <span className={styles.payLineText}>
                    {MK_NAME}, {peopleCount} {pluralUchasnyk(peopleCount)}
                  </span>
                  <span className={styles.payLineSum}>
                    {full.toLocaleString('uk-UA')} грн
                  </span>
                </div>
                {promoStatus === 'valid' && (
                  <>
                    <div className={styles.payLine}>
                      <span className={styles.payLineText}>Знижка за промокодом ({promoDiscount}%)</span>
                      <span className={styles.payLineSum}>−{(full - discounted).toLocaleString('uk-UA')} грн</span>
                    </div>
                    <div className={styles.payLine}>
                      <span className={styles.payLineText}><strong>Разом до сплати</strong></span>
                      <span className={styles.payLineSum}><strong>{discounted.toLocaleString('uk-UA')} грн</strong></span>
                    </div>
                  </>
                )}
              </>
            )
          })()}

          {/* Сертифікат покриває всіх */}
          {payMethod === 'certificate' && certVal.status === 'valid' && !isMixed && (
            <div className={styles.payLine}>
              <span className={styles.payLineText}>Сума до сплати</span>
              <span className={styles.payLineSum}>0 грн</span>
            </div>
          )}

          {/* Сертифікат покриває частину */}
          {payMethod === 'certificate' && certVal.status === 'valid' && isMixed && (
            <>
              <div className={styles.payLine}>
                <span className={styles.payLineText}>
                  {MK_NAME} по сертифікату, {certCovers} {pluralUchasnyk(certCovers)}
                </span>
                <span className={styles.payLineSum}>0 грн</span>
              </div>
              <div className={styles.payLine}>
                <span className={styles.payLineText}>
                  {MK_NAME}, {extraCount} {pluralUchasnyk(extraCount)}
                </span>
                <span className={styles.payLineSum}>
                  {(extraCount * pricePerPerson).toLocaleString('uk-UA')} грн
                </span>
              </div>
            </>
          )}
        </div>
      )}

      {serverError && <p className={styles.serverError}>{serverError}</p>}

      <button
        type="submit"
        className={styles.submit}
        disabled={
          !selectedSlot ||
          submitting ||
          !safetyRules ||
          (isPair && !pairConfirm) ||
          (!isPair && payMethod === 'certificate' && certVal.status !== 'valid')
        }
      >
        {submitting
          ? 'Надсилаємо…'
          : !isPair && payMethod === 'certificate' && !isMixed
            ? 'Записатись'
            : 'Записатись та оплатити'}
      </button>

      {!selectedSlot && <p className={styles.hint}>Спочатку оберіть слот вище</p>}
      {selectedSlot && isPair && !(safetyRules && pairConfirm) && (
        <p className={styles.hint}>Щоб продовжити, підтвердьте обидві галочки вище</p>
      )}
    </form>
  )
}
