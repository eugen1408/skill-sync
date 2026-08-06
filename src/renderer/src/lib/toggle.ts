/**
 * Возвращает новый Set с переключённым элементом.
 *
 * Именно новый объект: рунам Svelte нужна замена ссылки, чтобы перерисовать зависимости.
 * Функция была продублирована байт-в-байт в JobsBar и SkillDetail.
 */
export function toggleInSet<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set)
  if (next.has(value)) next.delete(value)
  else next.add(value)
  return next
}
