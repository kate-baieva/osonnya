'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import type { Order } from '@/lib/orders'
import type { Piece } from '@/lib/piece-types'
import type { ScheduleItem } from '@/lib/schedule'
import { STUDIOS } from '@/lib/studios'
import { isPairComment } from '@/lib/mk-format'
import { isPartyComment } from '@/lib/mk-party'
import ui from './ui.module.css'
import { compressImage } from '@/lib/compress-image'
import styles from './MkScreen.module.css'

const ACCOUNTS = ['Готівка студія', 'Ощад ФОП', 'Моно ФОП', 'Переказ на картку', 'WayForPay']

const TYPE_LABEL: Record<string, string> = {
  group: 'Груповий', indiv: 'Індивідуальний', kids: 'Дитячий',
}

function formatDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('uk-UA', {
    weekday: 'long', day: 'numeric', month: 'long',
  })
}

const money = (n: number) => `${n.toLocaleString('uk-UA')} грн`

export default function MkScreen({
  studioId,
  mkKey,
  backHref,
}: {
  studioId: string
  mkKey: string
  backHref: string
}) {
  const [slot, setSlot] = useState<ScheduleItem | null>(null)
  const [orders, setOrders] = useState<Order[]>([])
  const [pieces, setPieces] = useState<Piece[]>([])
  const [addingPieceFor, setAddingPieceFor] = useState<Order | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [paying, setPaying] = useState<Order | null>(null)
  const [addingWalkIn, setAddingWalkIn] = useState(false)
  const [moving, setMoving] = useState<Order | null>(null)
  const [canManage, setCanManage] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/mk?studio=${studioId}&at=${encodeURIComponent(mkKey)}`)
      const json = await res.json()
      if (!res.ok) { setError(json.error ?? 'Не вдалося завантажити'); return }
      setSlot(json.slot)
      setOrders(json.orders)
      setPieces(json.pieces ?? [])
    } catch {
      setError("Немає з'єднання")
    } finally {
      setLoading(false)
    }
  }, [studioId, mkKey])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    fetch('/api/users').then((r) => setCanManage(r.ok)).catch(() => setCanManage(false))
  }, [])

  const send = async (payload: Record<string, unknown>) => {
    const res = await fetch('/api/mk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studio: studioId, ...payload }),
    })
    const json = await res.json()
    if (!res.ok) { setError(json.error ?? 'Не вдалося зберегти'); return false }
    await load()
    return true
  }

  const changeAttendance = async (order: Order, next: number) => {
    setOrders((prev) => prev.map((o) => (o.rowIndex === order.rowIndex ? { ...o, attended: next } : o)))
    await send({ action: 'attendance', rowIndex: order.rowIndex, attended: next })
  }

  const expected = orders.reduce((sum, o) => sum + o.people, 0)
  const arrived = orders.reduce((sum, o) => sum + (o.attended ?? o.people), 0)
  const paid = orders.reduce((sum, o) => sum + o.paid, 0)
  const debt = orders.reduce((sum, o) => sum + o.debt, 0)

  const mkDatetime = orders[0]?.mkDatetime ?? slot?.datetime ?? ''

  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ')
  const piecesOf = (client: string) =>
    pieces.filter((piece) => normalize(piece.client) === normalize(client))

  return (
    <>
      <Link href={backHref} className={ui.backLink}>← Назад до розкладу</Link>

      <div className={ui.pageHead}>
        <div className={ui.pageHeadText}>
          <h1 className={ui.title}>
            {slot ? `${TYPE_LABEL[slot.type] ?? ''} МК · ${formatDay(slot.date)}, ${slot.time}` : 'Майстер-клас'}
          </h1>
          <p className={ui.sub}>
            {STUDIOS[studioId]?.city}
            {slot?.title ? ` · ${slot.title}` : ''}
            {slot && slot.capacity > 0 ? ` · ${slot.booked} з ${slot.capacity} місць` : ''}
            {slot?.master ? ` · веде ${slot.master}` : ''}
          </p>
        </div>
        <button className={`${ui.btn} ${ui.btnPrimary}`} onClick={() => setAddingWalkIn(true)}>
          + Прийшли без запису
        </button>
      </div>

      {error && <p className={ui.error}>{error}</p>}
      {loading && <p className={ui.empty}>Завантаження…</p>}

      {!loading && (
        <>
          <div className={styles.totals}>
            <div className={styles.total}>
              <span className={styles.totalValue}>{expected}</span>
              <span className={styles.totalLabel}>записано осіб</span>
            </div>
            <div className={styles.total}>
              <span className={styles.totalValue}>{arrived}</span>
              <span className={styles.totalLabel}>прийшло</span>
            </div>
            <div className={styles.total}>
              <span className={styles.totalValue}>{money(paid)}</span>
              <span className={styles.totalLabel}>оплачено</span>
            </div>
            {debt > 0 && (
              <div className={`${styles.total} ${styles.totalDebt}`}>
                <span className={styles.totalValue}>{money(debt)}</span>
                <span className={styles.totalLabel}>лишилось зібрати</span>
              </div>
            )}
          </div>

          {orders.length === 0 && <p className={ui.empty}>На цей майстер-клас ще ніхто не записаний</p>}

          <div className={styles.list}>
            {orders.map((order) => {
              const attended = order.attended ?? order.people
              const cancelled = order.status !== '' && order.status !== 'booked'
              const noShow = attended === 0 || cancelled
              const changed = order.attended !== null && order.attended !== order.people

              return (
                <div key={order.rowIndex} className={`${styles.row} ${noShow ? styles.rowNoShow : ''}`}>
                  <div className={styles.main}>
                    <span className={styles.name}>{order.client || '—'}</span>
                    <span className={styles.meta}>
                      записано {order.people} {order.people === 1 ? 'особу' : 'осіб'}
                      {order.phone ? ` · ${order.phone}` : ''}
                    </span>
                    {order.certificate && <span className={styles.note}>сертифікат № {order.certificate}</span>}
                    {order.promo && <span className={styles.note}>промокод {order.promo}</span>}
                    {order.comment === 'Без запису' && <span className={styles.note}>прийшли без запису</span>}
                    {/* Скільки виробів ліпити на 1+1 — ніде, крім «Comment», не записано */}
                    {isPairComment(order.comment) && (
                      <span className={styles.notePair}>
                        1+1 · {order.comment.split(' · ')[1] ?? 'дорослий + дитина'}
                      </span>
                    )}
                    {/* Те саме для свята: скільки дітей і чи лишаються ще на годину */}
                    {isPartyComment(order.comment) && (
                      <span className={styles.notePair}>
                        {order.comment.split(' · ').slice(0, -1).join(' · ')}
                      </span>
                    )}
                    {cancelled && <span className={styles.note}>запис скасовано — місце вільне</span>}
                  </div>

                  <div className={styles.attend}>
                    <span className={styles.attendLabel}>прийшло</span>
                    <button
                      className={styles.countBtn}
                      disabled={attended <= 0}
                      onClick={() => changeAttendance(order, attended - 1)}
                    >−</button>
                    <span className={`${styles.countVal} ${changed ? styles.countChanged : ''}`}>{attended}</span>
                    <button
                      className={styles.countBtn}
                      onClick={() => changeAttendance(order, attended + 1)}
                    >+</button>
                  </div>

                  <div className={styles.pay}>
                    {order.debt > 0 ? (
                      <>
                        <span className={styles.debt}>Борг {money(order.debt)}</span>
                        <span className={styles.meta}>внесено {order.paid} з {order.amount}</span>
                      </>
                    ) : order.byCertificate ? (
                      <>
                        <span className={styles.ok}>Сертифікатом</span>
                        <span className={styles.meta}>
                          {order.paid > 0 ? `плюс ${money(order.paid)}` : 'доплати немає'}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className={styles.ok}>Оплачено {money(order.paid)}</span>
                        <span className={styles.meta}>
                          {order.prepayment > 0 ? 'передоплата' : 'на місці'}
                        </span>
                      </>
                    )}
                  </div>

                  <div className={styles.actions}>
                    <button
                      className={`${ui.btn} ${ui.btnSmall} ${order.debt > 0 ? ui.btnPrimary : ''}`}
                      onClick={() => setPaying(order)}
                    >Додати оплату</button>
                    <button
                      className={`${ui.btn} ${ui.btnSmall}`}
                      onClick={() => setAddingPieceFor(order)}
                    >
                      + Виріб
                      {piecesOf(order.client).length > 0 && ` (${piecesOf(order.client).length})`}
                    </button>
                    {canManage && (cancelled ? (
                      <button
                        className={`${ui.btn} ${ui.btnSmall}`}
                        onClick={() => send({
                          action: 'restore', rowIndex: order.rowIndex, mkDatetime: order.mkDatetime,
                        })}
                      >Повернути</button>
                    ) : (
                      <>
                        <button
                          className={`${ui.btn} ${ui.btnSmall}`}
                          onClick={() => setMoving(order)}
                        >Перенести</button>
                        <button
                          className={`${ui.btn} ${ui.btnSmall}`}
                          onClick={() => {
                            if (confirm(`Скасувати запис «${order.client}»? Місце звільниться.`)) {
                              send({ action: 'cancel', rowIndex: order.rowIndex, mkDatetime: order.mkDatetime })
                            }
                          }}
                        >Скасувати</button>
                      </>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        </>
      )}

      {!loading && pieces.length > 0 && (
        <section className={ui.card} style={{ marginTop: 18 }}>
          <h2 className={ui.cardTitle}>Вироби з цього майстер-класу · {pieces.length}</h2>
          <p className={ui.cardDesc}>Номери присвоєні автоматично, далі ними керує сторінка «Вироби»</p>
          <div className={styles.list}>
            {pieces.map((piece) => (
              <div key={piece.rowIndex} className={styles.row}>
                <div className={styles.main}>
                  <span className={styles.name}>№ {piece.number}</span>
                  <span className={styles.meta}>{piece.client}{piece.master ? ` · ${piece.master}` : ''}</span>
                </div>
                <span className={`${ui.pill} ${ui.pillMuted}`}>{piece.status || 'без статусу'}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {addingPieceFor && (
        <AddPieceDialog
          order={addingPieceFor}
          studioId={studioId}
          mkDatetime={mkDatetime}
          existing={piecesOf(addingPieceFor.client).length}
          onClose={() => setAddingPieceFor(null)}
          onSaved={async (warning) => {
            setAddingPieceFor(null)
            // Спершу перечитуємо список, і лише потім показуємо попередження:
            // load() починається з setError(''), тож у зворотному порядку
            // воно стиралось і майстриня нічого не бачила
            await load()
            if (warning) setError(warning)
          }}
        />
      )}

      {moving && (
        <MoveDialog
          order={moving}
          studioId={studioId}
          onClose={() => setMoving(null)}
          onMove={async (target) => {
            const ok = await send({
              action: 'move', rowIndex: moving.rowIndex,
              from: moving.mkDatetime, ...target,
            })
            if (ok) setMoving(null)
          }}
        />
      )}

      {paying && (
        <PaymentDialog
          order={paying}
          onClose={() => setPaying(null)}
          onSave={async (amount, account, date) => {
            const ok = await send({ action: 'payment', rowIndex: paying.rowIndex, amount, account, date })
            if (ok) setPaying(null)
          }}
        />
      )}

      {addingWalkIn && (
        <WalkInDialog
          mkDatetime={mkDatetime}
          mkType={slot?.type === 'indiv' ? 'individual' : 'group'}
          onClose={() => setAddingWalkIn(false)}
          onSave={async (entry) => {
            const ok = await send({ action: 'walk-in', mkDatetime, ...entry })
            if (ok) setAddingWalkIn(false)
          }}
        />
      )}
    </>
  )
}

function PaymentDialog({
  order,
  onClose,
  onSave,
}: {
  order: Order
  onClose: () => void
  onSave: (amount: number, account: string, date: string) => Promise<void>
}) {
  const [amount, setAmount] = useState(order.debt > 0 ? String(order.debt) : '')
  const [account, setAccount] = useState(ACCOUNTS[0])
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [saving, setSaving] = useState(false)

  return (
    <div className={styles.modalWrap}>
      <div className={styles.modalBack} onClick={onClose} />
      <div className={styles.modalCard}>
        <div className={styles.modalHead}>
          <h3 className={styles.modalTitle}>Додати оплату</h3>
          <button className={styles.modalClose} onClick={onClose}>×</button>
        </div>
        <p className={ui.cardDesc}>
          {order.client} · {order.people} {order.people === 1 ? 'особа' : 'осіб'} ·
          внесено {order.paid} з {order.amount}
        </p>

        <div className={ui.formGrid}>
          <div className={ui.field}>
            <label className={ui.label}>Сума, грн</label>
            <input
              className={ui.input} type="number" value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div className={ui.field}>
            <label className={ui.label}>Дата</label>
            <input className={ui.input} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className={`${ui.field} ${ui.fieldWide}`}>
            <label className={ui.label}>Вид оплати</label>
            <select className={ui.selectInput} value={account} onChange={(e) => setAccount(e.target.value)}>
              {ACCOUNTS.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </div>
        </div>

        <div className={ui.hint}>
          <b>Куди це потрапить</b>
          У колонки доплати в MK Orders — сума додасться до вже внесеної.
        </div>

        <div className={styles.modalFoot}>
          <button className={ui.btn} onClick={onClose}>Скасувати</button>
          <button
            className={`${ui.btn} ${ui.btnPrimary}`}
            disabled={saving || !(Number(amount) > 0)}
            onClick={async () => { setSaving(true); await onSave(Number(amount), account, date); setSaving(false) }}
          >{saving ? 'Зберігаємо…' : 'Зберегти'}</button>
        </div>
      </div>
    </div>
  )
}

function WalkInDialog({
  mkDatetime,
  mkType,
  onClose,
  onSave,
}: {
  mkDatetime: string
  mkType: string
  onClose: () => void
  onSave: (entry: Record<string, unknown>) => Promise<void>
}) {
  const [client, setClient] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [people, setPeople] = useState(1)
  const [amount, setAmount] = useState('')
  const [paid, setPaid] = useState('')
  const [account, setAccount] = useState(ACCOUNTS[0])
  const [saving, setSaving] = useState(false)

  return (
    <div className={styles.modalWrap}>
      <div className={styles.modalBack} onClick={onClose} />
      <div className={styles.modalCard}>
        <div className={styles.modalHead}>
          <h3 className={styles.modalTitle}>Прийшли без запису</h3>
          <button className={styles.modalClose} onClick={onClose}>×</button>
        </div>
        <p className={ui.cardDesc}>Новий запис у MK Orders на {mkDatetime || 'цей майстер-клас'}</p>

        <div className={ui.formGrid}>
          <div className={`${ui.field} ${ui.fieldWide}`}>
            <label className={ui.label}>Ім&apos;я та прізвище</label>
            <input
              className={ui.input} placeholder="Марія Шевченко"
              value={client} onChange={(e) => setClient(e.target.value)}
            />
          </div>

          <div className={ui.field}>
            <label className={ui.label}>Номер телефону</label>
            <input
              className={ui.input} type="tel" placeholder="0501234567"
              value={phone} onChange={(e) => setPhone(e.target.value)}
            />
            <span className={ui.fieldNote}>
              За ним людина впізнається серед наявних клієнтів. Без телефона
              контакт теж збережеться, але може задвоїтись із її ж старим записом
            </span>
          </div>

          <div className={ui.field}>
            <label className={ui.label}>Email (за бажанням)</label>
            <input
              className={ui.input} type="email" placeholder="example@email.com"
              value={email} onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className={ui.field}>
            <label className={ui.label}>Скільки осіб</label>
            <div className={ui.stepper}>
              <button className={ui.stepBtn} onClick={() => setPeople((n) => Math.max(1, n - 1))}>−</button>
              <span className={ui.stepVal}>{people}</span>
              <button className={ui.stepBtn} onClick={() => setPeople((n) => n + 1)}>+</button>
            </div>
          </div>
          <div className={ui.field}>
            <label className={ui.label}>Вартість, грн</label>
            <input
              className={ui.input} type="number" placeholder="1300"
              value={amount} onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div className={ui.field}>
            <label className={ui.label}>Сплачено зараз, грн</label>
            <input
              className={ui.input} type="number" placeholder="1300"
              value={paid} onChange={(e) => setPaid(e.target.value)}
            />
          </div>
          <div className={ui.field}>
            <label className={ui.label}>Вид оплати</label>
            <select className={ui.selectInput} value={account} onChange={(e) => setAccount(e.target.value)}>
              {ACCOUNTS.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </div>
        </div>

        <div className={styles.modalFoot}>
          <button className={ui.btn} onClick={onClose}>Скасувати</button>
          <button
            className={`${ui.btn} ${ui.btnPrimary}`}
            disabled={saving || !client.trim()}
            onClick={async () => {
              setSaving(true)
              await onSave({
                client: client.trim(),
                phone: phone.trim(),
                email: email.trim(),
                people,
                amount: Number(amount) || 0,
                paid: Number(paid) || 0,
                account, type: mkType,
              })
              setSaving(false)
            }}
          >{saving ? 'Додаємо…' : 'Додати'}</button>
        </div>
      </div>
    </div>
  )
}

function AddPieceDialog({
  order,
  studioId,
  mkDatetime,
  existing,
  onClose,
  onSaved,
}: {
  order: Order
  studioId: string
  mkDatetime: string
  existing: number
  onClose: () => void
  onSaved: (warning?: string) => Promise<void>
}) {
  const [photo, setPhoto] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const pick = (file: File | null) => {
    setPhoto(file)
    setPreview(file ? URL.createObjectURL(file) : null)
  }

  const save = async () => {
    setSaving(true)
    setError('')
    try {
      const form = new FormData()
      form.append('studio', studioId)
      form.append('client', order.client)
      form.append('mkDatetime', mkDatetime)
      // Стискаємо тут, а не на сервері: саме довге вивантаження великого
      // файлу впиралось в обмеження часу на функцію
      if (photo) form.append('photo', await compressImage(photo))

      const res = await fetch('/api/mk/pieces', { method: 'POST', body: form })
      const json = await res.json()
      if (!res.ok) { setError(json.error ?? 'Не вдалося створити виріб'); return }

      await onSaved(json.photoSaved === false
        ? `Виріб № ${json.number} створено, але фото не завантажилось. Додайте його зі сторінки «Вироби».`
        : undefined)
    } catch {
      setError("Немає з'єднання")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={styles.modalWrap}>
      <div className={styles.modalBack} onClick={onClose} />
      <div className={styles.modalCard}>
        <div className={styles.modalHead}>
          <h3 className={styles.modalTitle}>Додати виріб</h3>
          <button className={styles.modalClose} onClick={onClose}>×</button>
        </div>
        <p className={ui.cardDesc}>
          {order.client}
          {existing > 0 && ` · вже додано ${existing}`}
          {' · номер присвоїться автоматично'}
        </p>

        <label className={styles.photoPick}>
          {preview
            ? <img src={preview} alt="" className={styles.photoPreview} />
            : <span className={styles.photoHint}>Сфотографувати виріб</span>}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className={styles.photoInput}
            onChange={(e) => pick(e.target.files?.[0] ?? null)}
          />
        </label>

        {error && <p className={ui.error} style={{ marginTop: 12 }}>{error}</p>}

        <div className={styles.modalFoot}>
          <button className={ui.btn} onClick={onClose}>Скасувати</button>
          <button className={`${ui.btn} ${ui.btnPrimary}`} disabled={saving} onClick={save}>
            {saving ? 'Зберігаємо…' : 'Створити виріб'}
          </button>
        </div>
      </div>
    </div>
  )
}

// Переносять по-різному, залежно від того, на що людина записана.
// Груповий запис — лише на наявний слот: місця рахує формула в «Group MKs»
// по рядку слота, тож запис на дату без слота просто випав би з підрахунку.
// Індивідуальний МК слота не має взагалі — там довільні дата й час.
function MoveDialog({
  order,
  studioId,
  onClose,
  onMove,
}: {
  order: Order
  studioId: string
  onClose: () => void
  onMove: (target: { to?: string; date?: string; time?: string }) => Promise<void>
}) {
  const individual = order.type.trim().toLowerCase() === 'individual'
  const [curDate, curTime] = order.mkKey.split(' ')

  const [options, setOptions] = useState<ScheduleItem[]>([])
  const [target, setTarget] = useState('')
  const [date, setDate] = useState(curDate ?? '')
  const [time, setTime] = useState(curTime ?? '')
  const [loading, setLoading] = useState(!individual)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (individual) return
    fetch(`/api/schedule?studio=${studioId}`)
      .then((r) => r.json())
      .then((json) => {
        if (!Array.isArray(json)) return
        // Переносити є сенс лише на майбутні МК, і не на той самий
        const list = (json as ScheduleItem[]).filter((item) =>
          item.type !== 'kids' && `${item.date} ${item.time}` !== order.mkKey)
        setOptions(list)
        if (list[0]) setTarget(list[0].datetime)
      })
      .finally(() => setLoading(false))
  }, [individual, studioId, order.mkKey])

  const changed = date !== curDate || time !== curTime
  const canSave = individual ? Boolean(date && time && changed) : Boolean(target)

  return (
    <div className={styles.modalWrap}>
      <div className={styles.modalBack} onClick={onClose} />
      <div className={styles.modalCard}>
        <div className={styles.modalHead}>
          <h3 className={styles.modalTitle}>Перенести запис</h3>
          <button className={styles.modalClose} onClick={onClose}>×</button>
        </div>
        <p className={ui.cardDesc}>
          {order.client} · {order.people} {order.people === 1 ? 'особа' : 'осіб'}
        </p>

        {individual ? (
          <>
            <div className={ui.field}>
              <label className={ui.label}>Нова дата</label>
              <input className={ui.input} type="date" value={date}
                onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className={ui.field}>
              <label className={ui.label}>Новий час</label>
              <input className={ui.input} type="time" value={time}
                onChange={(e) => setTime(e.target.value)} />
            </div>
          </>
        ) : (
          <>
            {loading && <p className={ui.empty}>Завантаження…</p>}
            {!loading && options.length === 0 && (
              <p className={ui.empty}>Немає інших майстер-класів попереду</p>
            )}

            {options.length > 0 && (
              <div className={ui.field}>
                <label className={ui.label}>Куди перенести</label>
                <select className={ui.selectInput} value={target} onChange={(e) => setTarget(e.target.value)}>
                  {options.map((item) => (
                    <option key={item.id} value={item.datetime}>
                      {formatDay(item.date)}, {item.time}
                      {item.capacity > 0 ? ` · ${item.booked} з ${item.capacity}` : ''}
                      {item.title ? ` · ${item.title}` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </>
        )}

        <div className={ui.hint}>
          <b>Що зміниться</b>
          {individual
            ? 'Дата й час у цьому записі. Подію в календарі для індивідуального МК доведеться поправити вручну.'
            : 'Дата в записі, кількість місць на обох майстер-класах і обидві події в календарі.'}
        </div>

        <div className={styles.modalFoot}>
          <button className={ui.btn} onClick={onClose}>Скасувати</button>
          <button
            className={`${ui.btn} ${ui.btnPrimary}`}
            disabled={saving || !canSave}
            onClick={async () => {
              setSaving(true)
              await onMove(individual ? { date, time } : { to: target })
              setSaving(false)
            }}
          >{saving ? 'Переносимо…' : 'Перенести'}</button>
        </div>
      </div>
    </div>
  )
}
