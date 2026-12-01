'use client'

import { useEffect, useState, useCallback } from 'react'
import { useSearchParams } from 'next/navigation'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { STUDIOS } from '@/lib/studios'
import type { IndividualPrice } from '@/lib/google-sheets'
import styles from './IndividualBookingPage.module.css'
import LegalLinks from './LegalLinks'
import type { MkLinkFormat } from '@/lib/mk-link'
import { PARTY_TITLE, PARTY_HOURS } from '@/lib/mk-party'

const PREPAYMENT = 700

// ─── Типи ────────────────────────────────────────────────

interface BookingParams {
  studio: string
  date: string     // YYYY-MM-DD
  time: string     // HH:MM
  peopleCount: number
  totalPrice: number
  /** Яким форматом виписали посилання. Старі посилання формату не мають — це 'mk' */
  format?: MkLinkFormat
}

const formSchema = z.object({
  name:     z.string().min(2, 'Введіть ім\'я (мінімум 2 символи)').max(50),
  surname:  z.string().min(2, 'Введіть прізвище (мінімум 2 символи)').max(50),
  phone:    z.string().min(1, 'Введіть номер телефону')
              .regex(/^\+?3?8?0?\d{9}$|^0\d{9}$/, 'Введіть коректний номер (наприклад: 0501234567)'),
  instagram: z.string().min(1, 'Введіть нік або посилання на Instagram').max(100),
  email:     z.string().min(1, 'Введіть email').email('Введіть коректний email').max(100),
  // Пункт 8 Правил безпеки: онлайн ознайомлення підтверджується саме
  // відміткою у формі запису, тож без неї запис неможливий
  safetyRules: z.boolean()
    .refine((value) => value, 'Підтвердіть ознайомлення з Правилами безпеки'),
})
type FormInput = z.infer<typeof formSchema>

// ─── Helpers ─────────────────────────────────────────────

function isWeekend(dateStr: string): boolean {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dow = new Date(y, m - 1, d).getDay()
  return dow === 0 || dow === 6
}

function formatDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('uk-UA', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  })
}

function decodeParams(raw: string): BookingParams | null {
  try {
    const json = atob(raw.replace(/-/g, '+').replace(/_/g, '/'))
    return JSON.parse(json) as BookingParams
  } catch {
    return null
  }
}

function getPrice(prices: IndividualPrice[], count: number, weekend: boolean): number | null {
  const entry = prices.find((p) => p.peopleCount === count)
  if (!entry) return null
  return (weekend && entry.priceWeekend != null) ? entry.priceWeekend : entry.priceWeekday
}

// ─── Компонент ───────────────────────────────────────────

export default function IndividualBookingPage({ studioId }: { studioId: string }) {
  const searchParams = useSearchParams()
  const studio = STUDIOS[studioId]

  const [params, setParams] = useState<BookingParams | null>(null)
  const [prices, setPrices] = useState<IndividualPrice[]>([])
  const [extraHourPrice, setExtraHourPrice] = useState<number | null>(null)
  const [extraHour, setExtraHour] = useState(false)
  const [peopleCount, setPeopleCount] = useState(0)
  const [payMethod, setPayMethod] = useState<'card' | 'certificate'>('card')
  const [certCode, setCertCode] = useState('')
  const [certStatus, setCertStatus] = useState<'idle' | 'checking' | 'valid' | 'invalid'>('idle')
  const [certError, setCertError] = useState('')
  const [serverError, setServerError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [success, setSuccess] = useState(false)

  const { register, handleSubmit, formState: { errors }, watch } = useForm<FormInput>({
    resolver: zodResolver(formSchema),
    defaultValues: { safetyRules: false },
  })

  const safetyRules = watch('safetyRules')

  // Розкодовуємо параметри з URL
  useEffect(() => {
    const d = searchParams.get('d')
    if (!d) return
    const decoded = decodeParams(d)
    if (decoded) {
      setParams(decoded)
      setPeopleCount(decoded.peopleCount)
    }
  }, [searchParams])

  // Дитяче свято живе в інших рядках аркуша, ніж індивідуальний МК,
  // і має власну доплату за годину святкування
  const isParty = params?.format === 'party'

  // Завантажуємо ціни
  useEffect(() => {
    if (!studioId || !params) return
    const url = isParty
      ? `/api/party-prices?studio=${studioId}`
      : `/api/individual-prices?studio=${studioId}`
    fetch(url)
      .then((r) => r.json())
      .then((data: IndividualPrice[] | { prices: IndividualPrice[]; extraHour: number | null }) => {
        const list = Array.isArray(data) ? data : data.prices
        if (Array.isArray(list)) setPrices(list)
        if (!Array.isArray(data)) setExtraHourPrice(data.extraHour)
      })
  }, [studioId, params, isParty])

  const weekend    = params ? isWeekend(params.date) : false
  const basePrice  = prices.length > 0 ? (getPrice(prices, peopleCount, weekend) ?? 0) : (params?.totalPrice ?? 0)
  const extraCost  = isParty && extraHour && extraHourPrice != null ? extraHourPrice : 0
  const totalPrice = basePrice + extraCost
  const remainder  = Math.max(0, totalPrice - PREPAYMENT)

  const availableCounts = prices.map((p) => p.peopleCount)
  const minCount = availableCounts[0] ?? 2
  const maxCount = availableCounts[availableCounts.length - 1] ?? 10
  const priceEntry = prices.find((p) => p.peopleCount === peopleCount)

  const changeCount = useCallback((delta: number) => {
    setPeopleCount((prev) => {
      const next = prev + delta
      if (availableCounts.includes(next)) return next
      const sorted = [...availableCounts].sort((a, b) => Math.abs(a - next) - Math.abs(b - next))
      return sorted[0] ?? prev
    })
  }, [availableCounts])

  const checkCertificate = async () => {
    if (!certCode.trim()) return
    setCertStatus('checking')
    setCertError('')
    try {
      const res = await fetch('/api/validate-certificate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: certCode.trim(), studio: studioId, mkType: 'individual' }),
      })
      const json = await res.json()
      if (!res.ok || json.error) {
        setCertStatus('invalid')
        setCertError(json.error ?? 'Помилка перевірки')
        return
      }
      if (!json.valid) {
        setCertStatus('invalid')
        setCertError(json.reason)
        return
      }
      if (json.peopleCount < peopleCount) {
        setCertStatus('invalid')
        setCertError(`Сертифікат розрахований на ${json.peopleCount} учасн., а ви вказали ${peopleCount}`)
        return
      }
      setCertStatus('valid')
    } catch {
      setCertStatus('invalid')
      setCertError('Немає з\'єднання. Спробуйте ще раз.')
    }
  }

  const isLocalhost = typeof window !== 'undefined' && window.location.hostname === 'localhost'

  const buildBody = (data: FormInput, skipPayment = false): Record<string, unknown> => ({
    ...data,
    peopleCount,
    studio: studioId,
    date: params!.date,
    time: params!.time,
    totalPrice,
    // Суму сервер перерахує сам; формат і годину — ні, їх треба передати
    format: isParty ? 'party' : 'mk',
    ...(isParty ? { extraHour } : {}),
    ...(skipPayment ? { skipPayment: true } : {}),
  })

  const doSubmit = async (data: FormInput, skipPayment = false) => {
    if (!params) return
    if (payMethod === 'certificate' && certStatus !== 'valid' && !skipPayment) {
      setServerError('Спочатку перевірте код сертифікату')
      return
    }
    setServerError('')
    setSubmitting(true)
    try {
      const body = buildBody(data, skipPayment)
      if (payMethod === 'certificate' && !skipPayment) body.certificateCode = certCode.trim()

      const res = await fetch('/api/register-individual', {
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
      setSuccess(true)
    } catch {
      setServerError('Немає з\'єднання з інтернетом. Спробуйте ще раз.')
    } finally {
      setSubmitting(false)
    }
  }

  const onSubmit = (data: FormInput) => doSubmit(data)

  // ─── Success ─────────────────────────────────────────────

  if (success) {
    return (
      <main className={styles.main}>
        <img src="/logo.svg" alt="Osonnya" className={styles.logo} />
        <div className={styles.successCard}>
          <div className={styles.successIcon}>✓</div>
          <h1 className={styles.successHeading}>
            Дякуємо за реєстрацію!<br />Із нетерпінням чекаємо на вас в Осонні
          </h1>
          <p className={styles.successAddress}>
            {studio?.name} · {studio?.address}
          </p>
        </div>
      </main>
    )
  }

  // ─── Помилка розкодування ────────────────────────────────

  if (!params) {
    return (
      <main className={styles.main}>
        <img src="/logo.svg" alt="Osonnya" className={styles.logo} />
        <p className={styles.errorMsg}>Посилання недійсне або застаріло. Зверніться до студії.</p>

        <LegalLinks />
      </main>
    )
  }

  const hasWeekendPrices = prices.some((p) => p.priceWeekend != null)

  return (
    <main className={styles.main}>
      <img src="/logo.svg" alt="Osonnya" className={styles.logo} />

      {/* Заголовок */}
      <div className={styles.header}>
        <h1 className={styles.title}>
          Запис на «{isParty
            ? PARTY_TITLE
            : priceEntry?.label ?? `Індивідуальний майстер-клас на ${peopleCount} людей`}»
        </h1>
        <div className={styles.meta}>
          <span className={styles.metaItem}>📅 {formatDate(params.date)}</span>
          <span className={styles.metaItem}>🕐 {params.time}</span>
          {hasWeekendPrices && (
            <span className={`${styles.dayBadge} ${weekend ? styles.weekend : styles.weekday}`}>
              {weekend ? 'вихідний' : 'будній день'}
            </span>
          )}
        </div>
      </div>

      {/* Кількість та вартість */}
      <div className={styles.priceCard}>
        <div className={styles.priceRow}>
          <div className={styles.countField}>
            <span className={styles.priceLabel}>{isParty ? 'Кількість дітей' : 'Кількість учасників'}</span>
            <div className={styles.counter}>
              <button type="button" className={styles.counterBtn}
                disabled={peopleCount <= minCount} onClick={() => changeCount(-1)}>−</button>
              <span className={styles.counterValue}>{peopleCount}</span>
              <button type="button" className={styles.counterBtn}
                disabled={peopleCount >= maxCount} onClick={() => changeCount(1)}>+</button>
            </div>
          </div>
          <div className={styles.priceField}>
            <span className={styles.priceLabel}>Вартість</span>
            <span className={styles.priceValue}>{totalPrice.toLocaleString('uk-UA')} грн</span>
          </div>
        </div>
        {/* Розкладка суми: щоб число не виглядало як узяте зі стелі */}
        {priceEntry?.pricePerPerson != null && (
          <p className={styles.perPerson}>
            {peopleCount} × {priceEntry.pricePerPerson.toLocaleString('uk-UA')} грн
            {extraCost > 0 && ` + година святкування ${extraCost.toLocaleString('uk-UA')} грн`}
          </p>
        )}

        {/* Додаткову годину обирає сама людина — майстриня її не вгадує */}
        {isParty && extraHourPrice != null && (
          <label className={styles.extraHourRow}>
            <input
              type="checkbox"
              checked={extraHour}
              onChange={(e) => setExtraHour(e.target.checked)}
            />
            <span>
              Додаткова година в студії для святкування
              {' — '}<strong>{extraHourPrice.toLocaleString('uk-UA')} грн</strong>
              <span className={styles.extraHourNote}>
                Саме ліплення триває {String(PARTY_HOURS).replace('.', ',')} години.
                Година зверху — це вже торт і подарунки.
              </span>
            </span>
          </label>
        )}

        <p className={styles.prepayNote}>
          ⏰ Час бронюється після внесення передоплати у розмірі {PREPAYMENT} грн
        </p>
        {isParty && (
          <p className={styles.prepayNote}>
            🔥 Випал і глазурування — окремо за кожен виріб, за прайсом студії.
            Порахуємо після свята, коли буде видно, що саме лишаєте на випал.
          </p>
        )}
      </div>

      {/* Форма */}
      <form className={styles.form} onSubmit={handleSubmit(onSubmit)} noValidate>
        <div className={styles.formRow}>
          <div className={styles.field}>
            <label htmlFor="name">Ім'я</label>
            <input id="name" type="text" placeholder="Олена"
              {...register('name')}
              className={errors.name ? styles.inputError : ''} />
            {errors.name && <span className={styles.error}>{errors.name.message}</span>}
          </div>
          <div className={styles.field}>
            <label htmlFor="surname">Прізвище</label>
            <input id="surname" type="text" placeholder="Коваль"
              {...register('surname')}
              className={errors.surname ? styles.inputError : ''} />
            {errors.surname && <span className={styles.error}>{errors.surname.message}</span>}
          </div>
        </div>

        <div className={styles.field}>
          <label htmlFor="phone">Номер телефону</label>
          <input id="phone" type="tel" placeholder="0501234567"
            {...register('phone')}
            className={errors.phone ? styles.inputError : ''} />
          {errors.phone && <span className={styles.error}>{errors.phone.message}</span>}
        </div>

        <div className={styles.field}>
          <label htmlFor="instagram">Instagram</label>
          <input id="instagram" type="text" placeholder="@username або посилання"
            {...register('instagram')}
            className={errors.instagram ? styles.inputError : ''} />
          {errors.instagram && <span className={styles.error}>{errors.instagram.message}</span>}
        </div>
        <div className={styles.field}>
          <label htmlFor="email">Email</label>
          <input id="email" type="email" placeholder="example@email.com"
            {...register('email')}
            className={errors.email ? styles.inputError : ''} />
          {errors.email && <span className={styles.error}>{errors.email.message}</span>}
        </div>


        {/* Спосіб оплати. На дитячому святі його немає: сертифіката й
            промокоду на цей формат поки не продаємо. */}
        {!isParty && (
        <div className={styles.field}>
          <label>Спосіб оплати</label>
          <div className={styles.payToggle}>
            <button type="button"
              className={`${styles.toggleBtn} ${payMethod === 'card' ? styles.toggleActive : ''}`}
              onClick={() => { setPayMethod('card'); setCertStatus('idle'); setCertError('') }}>
              Карткою
            </button>
            <button type="button"
              className={`${styles.toggleBtn} ${payMethod === 'certificate' ? styles.toggleActive : ''}`}
              onClick={() => { setPayMethod('certificate'); setServerError('') }}>
              Сертифікат
            </button>
          </div>
        </div>
        )}

        {/* Блок сертифікату */}
        {!isParty && payMethod === 'certificate' && (
          <div className={styles.certBlock}>
            <label className={styles.certLabel}>Код сертифікату</label>
            <div className={styles.certRow}>
              <input type="text" placeholder="Введіть номер сертифікату"
                value={certCode}
                onChange={(e) => { setCertCode(e.target.value); setCertStatus('idle'); setCertError('') }}
                className={`${styles.certInput} ${
                  certStatus === 'valid' ? styles.certValid :
                  certStatus === 'invalid' ? styles.certInvalid : ''
                }`} />
              <button type="button" className={styles.certCheckBtn}
                disabled={!certCode.trim() || certStatus === 'checking'}
                onClick={checkCertificate}>
                {certStatus === 'checking' ? '…' : 'Перевірити'}
              </button>
            </div>
            {certStatus === 'valid' && (
              <p className={styles.certOk}>✓ Сертифікат дійсний</p>
            )}
            {certStatus === 'invalid' && (
              <p className={styles.certErr}>{certError}</p>
            )}
          </div>
        )}

        {/* Підсумок оплати */}
        {payMethod === 'card' && (
          <div className={styles.paymentSummary}>
            <div className={styles.payNow}>
              До сплати зараз — <strong>{PREPAYMENT} грн</strong>
            </div>
            {remainder > 0 && (
              <div className={styles.payLater}>
                До сплати під час {isParty ? 'свята' : 'майстер-класу'} — {remainder.toLocaleString('uk-UA')} грн
              </div>
            )}
          </div>
        )}

        {serverError && <p className={styles.serverError}>{serverError}</p>}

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

        <button type="submit" className={styles.submit}
          disabled={submitting || !safetyRules || (payMethod === 'certificate' && certStatus !== 'valid')}>
          {submitting ? 'Надсилаємо…'
            : payMethod === 'certificate' ? 'Записатись'
            : 'Записатись та оплатити'}
        </button>

        {/* Кнопка тільки на localhost — пропускає оплату */}
        {isLocalhost && (
          <button
            type="button"
            className={styles.testBtn}
            disabled={submitting}
            onClick={handleSubmit((data) => doSubmit(data, true))}
          >
            🧪 Тест без оплати
          </button>
        )}
      </form>

      <LegalLinks />
    </main>
  )
}
