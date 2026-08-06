import { describe, it, expect } from 'vitest'
import { resolveSourceSkillDir } from '../src/main/installer/paths'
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
