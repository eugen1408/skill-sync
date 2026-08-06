import { describe, it, expect } from 'vitest'
import {
  resolveSourceSkillDir,
  isSafeSkillName,
  assertSafeSkillName,
  canonicalSkillPath,
  pathContextFromSettings
} from '../src/main/installer/paths'
import { parseOfficialRef } from '../src/main/version/parseRepo'
import { skillFolderPath } from '../src/main/version/parseRepo'
import { globalLockPath } from '../src/main/agentPaths'

describe('resolveSourceSkillDir', () => {
  it('корень источника: "." / пусто / null → сам base', () => {
    expect(resolveSourceSkillDir('/src', '.')).toBe('/src')
    expect(resolveSourceSkillDir('/src', '')).toBe('/src')
    expect(resolveSourceSkillDir('/src', null)).toBe('/src')
    expect(resolveSourceSkillDir('/src', undefined)).toBe('/src')
    expect(resolveSourceSkillDir('/src', '   ')).toBe('/src')
  })

  it('вложенный sourceRef приклеивается к base', () => {
    expect(resolveSourceSkillDir('/src', 'a')).toBe('/src/a')
    expect(resolveSourceSkillDir('/src', 'skills/react')).toBe('/src/skills/react')
  })
})

describe('skillFolderPath', () => {
  it('срезает SKILL.md и хвостовой слэш', () => {
    expect(skillFolderPath('a/b/SKILL.md')).toBe('a/b')
    expect(skillFolderPath('a/b/')).toBe('a/b')
    expect(skillFolderPath('a/b')).toBe('a/b')
  })

  it('корневой SKILL.md и пустой ввод → null', () => {
    expect(skillFolderPath('SKILL.md')).toBeNull()
    expect(skillFolderPath('')).toBeNull()
    expect(skillFolderPath(null)).toBeNull()
    expect(skillFolderPath(undefined)).toBeNull()
  })

  it('нормализует бэкслеши (Windows-записи CLI)', () => {
    expect(skillFolderPath('a\\b\\SKILL.md')).toBe('a/b')
    expect(skillFolderPath('a\\b')).toBe('a/b')
  })

  it('регистр SKILL.md не важен', () => {
    expect(skillFolderPath('a/skill.md')).toBe('a')
  })
})

describe('globalLockPath', () => {
  it('XDG_STATE_HOME задан → $XDG_STATE_HOME/skills/.skill-lock.json', () => {
    expect(globalLockPath('/home/u', { XDG_STATE_HOME: '/state' })).toBe(
      '/state/skills/.skill-lock.json'
    )
  })

  it('без XDG_STATE_HOME → ~/.agents/.skill-lock.json', () => {
    expect(globalLockPath('/home/u', {})).toBe('/home/u/.agents/.skill-lock.json')
  })
})

// Регрессия: имя skill берётся из frontmatter SKILL.md (недоверенные данные) и уходит в
// join() + рекурсивное удаление при переустановке — `../../x` выводил канонический путь
// за пределы .agents/skills.
describe('валидация имени skill', () => {
  it('пропускает обычные имена', () => {
    for (const name of ['pptx', 'swift-concurrency', 'My_Skill.v2']) {
      expect(isSafeSkillName(name), name).toBe(true)
    }
  })

  it('отклоняет traversal, разделители пути и управляющие символы', () => {
    for (const name of ['..', '.', '', '../../evil', 'a/b', 'a\\b', 'a\u0000b', '/abs']) {
      expect(isSafeSkillName(name), JSON.stringify(name)).toBe(false)
    }
  })

  it('assertSafeSkillName бросает INSTALL_FAILED', () => {
    expect(() => assertSafeSkillName('../../x')).toThrow(/Недопустимое имя skill/)
    expect(assertSafeSkillName('ok')).toBe('ok')
  })

  it('canonicalSkillPath не выпускает путь за пределы .agents/skills', () => {
    const ctx = { scope: 'global' as const, home: '/home/u', cwd: '/cwd' }
    expect(canonicalSkillPath(ctx, 'alpha')).toBe('/home/u/.agents/skills/alpha')
    expect(() => canonicalSkillPath(ctx, '../../.ssh')).toThrow()
  })

  it('resolveSourceSkillDir отклоняет выход за пределы источника', () => {
    expect(() => resolveSourceSkillDir('/src', '../../etc')).toThrow(/Недопустимый путь/)
    expect(() => resolveSourceSkillDir('/src', '/etc')).toThrow(/Недопустимый путь/)
    expect(() => resolveSourceSkillDir('/src', 'a/../../b')).toThrow(/Недопустимый путь/)
    // Нормальные вложенные пути по-прежнему работают.
    expect(resolveSourceSkillDir('/src', 'a/b')).toBe('/src/a/b')
  })
})

// Регрессия: `catalog:canonicalPath` собирал путь руками и игнорировал install.scope,
// поэтому для проектного scope показывал несуществующий глобальный путь.
describe('pathContextFromSettings', () => {
  it('global — от домашнего каталога, project — от cwd', () => {
    const global = pathContextFromSettings({ scope: 'global' })
    const project = pathContextFromSettings({ scope: 'project' })
    expect(canonicalSkillPath(global, 'a')).toBe(`${global.home}/.agents/skills/a`)
    expect(canonicalSkillPath(project, 'a')).toBe(`${project.cwd}/.agents/skills/a`)
  })

  it('installDir перекрывает и scope', () => {
    const ctx = pathContextFromSettings({ scope: 'global', installDir: '/opt/skills' })
    expect(canonicalSkillPath(ctx, 'a')).toBe('/opt/skills/.agents/skills/a')
  })
})

// Регрессия: три разных регулярки для `owner/repo@slug` расходились на краевых случаях —
// одна принимала любую левую часть, и `installed@foo` давала ссылку на skills.sh.
describe('parseOfficialRef', () => {
  it('разбирает owner/repo@slug', () => {
    expect(parseOfficialRef('o/r@slug')).toEqual({ ownerRepo: 'o/r', slug: 'slug' })
  })

  it('допускает вложенный путь репозитория', () => {
    expect(parseOfficialRef('g/sub/r@slug')).toEqual({ ownerRepo: 'g/sub/r', slug: 'slug' })
  })

  it('отклоняет неоднозначный ref с несколькими @ (в пути репозитория @ быть не может)', () => {
    expect(parseOfficialRef('o/r@a@b')).toBeNull()
  })

  it('отклоняет левую часть без слэша (напр. внутренний id `installed`)', () => {
    expect(parseOfficialRef('installed@foo')).toBeNull()
  })

  it('отклоняет мусор', () => {
    for (const ref of ['o/r', '', '@slug', 'o/r@', 'o r@slug', null, undefined]) {
      expect(parseOfficialRef(ref), JSON.stringify(ref)).toBeNull()
    }
  })
})
