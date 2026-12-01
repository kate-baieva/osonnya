// Формат «Абонемент» — кілька занять, куплених наперед.
//
// Живе окремим файлом з тієї ж причини, що й `mk-format.ts`: його імпортують
// екрани сертифікатів у браузері, а разом із `google-sheets.ts` у клієнтський
// бандл заїхав би `googleapis` і збірка впала б на `Can't resolve 'fs'`.
//
// Чим абонемент відрізняється від решти форматів:
//   • він не про кількість людей, а про кількість занять — тому скрізь, де
//     решта форматів пише «учасників», абонемент пише «занять»;
//   • у застосунку його можна лише **купити сертифікатом**; самі заняття
//     відмічає майстриня в студії, запису на них немає;
//   • у колонку «MK Type» аркуша «Certificate Orders» він лягає як
//     `individual` — третього значення в тому списку немає (`mk-type.ts`).

/** Чи це рядок абонемента — за назвою з аркуша «Prices» */
export function isSubscriptionLabel(label: string): boolean {
  return String(label ?? '').trim().toLowerCase().startsWith('абонемент')
}

/** Скільки занять в абонементі. null — якщо в назві немає числа */
export function subscriptionLessons(label: string): number | null {
  const match = String(label ?? '').match(/(\d+)\s*занят/i)
  return match ? parseInt(match[1]) : null
}

export function pluralLessons(count: number): string {
  if (count % 10 === 1 && count % 100 !== 11) return 'заняття'
  if ([2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100)) return 'заняття'
  return 'занять'
}

/** «3 заняття» / «6 занять» — для екранів, листів і картинки сертифіката */
export function subscriptionLessonsLabel(label: string): string | null {
  const lessons = subscriptionLessons(label)
  return lessons == null ? null : `${lessons} ${pluralLessons(lessons)}`
}
