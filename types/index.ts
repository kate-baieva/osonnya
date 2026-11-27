export interface Slot {
  id: string        // EventId або datetime-рядок
  datetime: string  // оригінальний рядок "2025-02-15 15:30:00" для запису в таблицю
  date: string      // "2025-02-15"
  time: string      // "15:30"
  title: string     // назва майстер-класу (колонка E)
  capacity: number
  registered: number
  spotsRemaining: number
  // Формат слота з колонки «Type». На 'pair' записатись можна лише парою
  // 1+1, на 'group' — лише звичайним записом; це перевіряє і сервер.
  format: 'group' | 'pair'
}

export interface RegistrationPayload {
  slotId: string
  name: string
  surname: string
  phone: string
  instagram?: string
  peopleCount: number
}
