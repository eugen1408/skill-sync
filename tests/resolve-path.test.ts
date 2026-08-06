import { describe, it, expect } from 'vitest'
import { extractMarkedPath, isSanePathEntry } from '../src/main/installer/resolvePath'

// Регрессия: `.zshrc` печатает баннер (список tmux-сессий, приветствие), и без маркеров
// он попадал в PATH первой записью — spawn падал с ENAMETOOLONG, git не находился,
// все git-источники висели в статусе «Индексация не завершена».
const BANNER = '[1;34m╭─ Tmux Sessions[0m\n│ ● skill-sync 1 windows\n╰────────\n\n'

describe('extractMarkedPath', () => {
  const wrap = (path: string): string => `__SKILL_SYNC_PATH_START__${path}__SKILL_SYNC_PATH_END__`

  it('вырезает PATH из вывода с баннером shell', () => {
    expect(extractMarkedPath(BANNER + wrap('/usr/bin:/bin'))).toBe('/usr/bin:/bin')
  })

  it('игнорирует вывод после закрывающего маркера', () => {
    expect(extractMarkedPath(wrap('/usr/bin') + '\nsome trailing noise')).toBe('/usr/bin')
  })

  it('null, если маркеров нет', () => {
    expect(extractMarkedPath(BANNER)).toBeNull()
    expect(extractMarkedPath('__SKILL_SYNC_PATH_START__/usr/bin')).toBeNull()
  })

  it('null для пустого PATH', () => {
    expect(extractMarkedPath(wrap('  '))).toBeNull()
  })
})

describe('isSanePathEntry', () => {
  it('принимает абсолютные пути', () => {
    expect(isSanePathEntry('/opt/homebrew/bin')).toBe(true)
    expect(isSanePathEntry('/Users/a/.mint/bin/')).toBe(true)
  })

  it('отбрасывает записи с управляющими символами и ESC-последовательностями', () => {
    expect(isSanePathEntry(BANNER + '/usr/bin')).toBe(false)
    expect(isSanePathEntry('/usr/bin\n/bin')).toBe(false)
  })

  it('отбрасывает относительные пути и слишком длинные записи', () => {
    expect(isSanePathEntry('usr/bin')).toBe(false)
    expect(isSanePathEntry('')).toBe(false)
    expect(isSanePathEntry('/' + 'a'.repeat(1024))).toBe(false)
  })
})
