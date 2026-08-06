import { describe, it, expect } from 'vitest'
import { NotificationCenter } from '../src/main/notifications/NotificationCenter'
import type { AppNotification } from '../src/shared/domain/notification'

function make(): { center: NotificationCenter; emitted: AppNotification[] } {
  const emitted: AppNotification[] = []
  return {
    center: new NotificationCenter({ emit: (n) => emitted.push(n) }),
    emitted
  }
}

describe('NotificationCenter', () => {
  it('дедуп подавляет повтор того же события', () => {
    const { center } = make()
    const input = { type: 'update_available' as const, title: 'T', message: 'M', skillId: 's1' }
    expect(center.add(input, 'v2')).not.toBeNull()
    expect(center.add(input, 'v2')).toBeNull()
    expect(center.add(input, 'v3')).not.toBeNull()
    expect(center.list()).toHaveLength(2)
  })

  // Регрессия: набор ключей дедупа рос неограниченно (длинная сессия в трее + расписание).
  it('число ключей дедупа ограничено, старые вытесняются', () => {
    const { center } = make()
    for (let i = 0; i < 1200; i += 1) {
      center.add({ type: 'update_available', title: 'T', message: 'M', skillId: `s${i}` }, 'v1')
    }
    // Самый старый ключ вытеснен → уведомление проходит снова.
    expect(
      center.add({ type: 'update_available', title: 'T', message: 'M', skillId: 's0' }, 'v1')
    ).not.toBeNull()
    // Свежий ключ всё ещё подавляется.
    expect(
      center.add({ type: 'update_available', title: 'T', message: 'M', skillId: 's1199' }, 'v1')
    ).toBeNull()
  })

  // Регрессия: clear() чистил только историю, поэтому после «очистить» подавленное
  // уведомление уже никогда не могло прийти повторно.
  it('clear() сбрасывает и историю, и дедуп', () => {
    const { center } = make()
    const input = { type: 'update_available' as const, title: 'T', message: 'M', skillId: 's1' }
    center.add(input, 'v2')
    center.clear()
    expect(center.list()).toEqual([])
    expect(center.add(input, 'v2')).not.toBeNull()
  })

  it('история ограничена maxHistory, новые сверху', () => {
    const emitted: AppNotification[] = []
    const center = new NotificationCenter({ emit: (n) => emitted.push(n), maxHistory: 3 })
    for (const name of ['a', 'b', 'c', 'd']) {
      center.add({ type: 'update_success', title: name, message: '' })
    }
    expect(center.list().map((n) => n.title)).toEqual(['d', 'c', 'b'])
    expect(emitted).toHaveLength(4)
  })
})
