import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanInstalledSkills } from '../src/main/registry/installedScanner'
import { KNOWN_AGENTS } from '../src/shared/domain/agent'

/**
 * Агенты, читающие общий канонический каталог `.agents/skills`: скил, лежащий там,
 * автоматически виден им всем. Выводим из KNOWN_AGENTS, а не хардкодим — иначе тест
 * ломается при каждом добавлении агента и перестаёт отражать реальный контракт.
 */
const CANONICAL_DIR_AGENTS = KNOWN_AGENTS.filter((a) => a.globalDir === '.agents/skills')
  .map((a) => a.id)
  .sort()

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'skillsync-scan-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe('scanInstalledSkills', () => {
  it('находит установленные по каталогам агентов, группирует по slug, включает симлинки, пропускает dot', async () => {
    // Claude: обычный каталог + служебный dot-каталог (пропускается).
    mkdirSync(join(home, '.claude', 'skills', 'alpha'), { recursive: true })
    writeFileSync(join(home, '.claude', 'skills', 'alpha', 'SKILL.md'), 'x')
    mkdirSync(join(home, '.claude', 'skills', '.system'), { recursive: true })

    // Cursor: другой skill.
    mkdirSync(join(home, '.cursor', 'skills', 'beta'), { recursive: true })
    writeFileSync(join(home, '.cursor', 'skills', 'beta', 'SKILL.md'), 'x')

    // Codex: симлинк на канонический каталог (модель CLI).
    mkdirSync(join(home, '.agents', 'skills', 'gamma'), { recursive: true })
    writeFileSync(join(home, '.agents', 'skills', 'gamma', 'SKILL.md'), 'x')
    mkdirSync(join(home, '.codex', 'skills'), { recursive: true })
    symlinkSync(join(home, '.agents', 'skills', 'gamma'), join(home, '.codex', 'skills', 'gamma'))

    const map = await scanInstalledSkills(home)

    expect(map.get('alpha')?.map((i) => i.agent)).toEqual(['claude-code'])
    expect(map.get('beta')?.map((i) => i.agent)).toEqual(['cursor'])
    // gamma лежит в каноническом `.agents/skills` → его видят и codex (по симлинку),
    // и все агенты, у которых globalDir === '.agents/skills'.
    expect(
      map
        .get('gamma')
        ?.map((i) => i.agent)
        .sort()
    ).toEqual([...CANONICAL_DIR_AGENTS, 'codex'].sort())
    expect(map.has('system')).toBe(false) // .system пропущен
  })

  it('пустой home → пустая карта', async () => {
    const map = await scanInstalledSkills(home)
    expect(map.size).toBe(0)
  })

  it('игнорирует папки без SKILL.md (например, synced), битые симлинки и симлинки на файлы', async () => {
    // Посторонняя папка synced со вложенными подкаталогами и даже SKILL.md внутри них, но без корневого SKILL.md
    mkdirSync(join(home, '.agents', 'skills', 'synced', 'bucket-1', 'docx'), { recursive: true })
    writeFileSync(join(home, '.agents', 'skills', 'synced', 'bucket-1', 'manifest.json'), '{}')
    writeFileSync(
      join(home, '.agents', 'skills', 'synced', 'bucket-1', 'docx', 'SKILL.md'),
      'nested'
    )

    // Симлинк на такую папку в агентском каталоге тоже не должен считаться скилом
    mkdirSync(join(home, '.claude', 'skills'), { recursive: true })
    symlinkSync(
      join(home, '.agents', 'skills', 'synced'),
      join(home, '.claude', 'skills', 'synced')
    )

    // Битый симлинк и симлинк на обычный файл
    symlinkSync(
      join(home, '.agents', 'skills', 'missing'),
      join(home, '.claude', 'skills', 'broken')
    )
    writeFileSync(join(home, 'plain.txt'), 'not a dir')
    symlinkSync(join(home, 'plain.txt'), join(home, '.claude', 'skills', 'file-link'))

    // Валидный skill с нижним регистром skill.md
    mkdirSync(join(home, '.agents', 'skills', 'valid-lower'), { recursive: true })
    writeFileSync(join(home, '.agents', 'skills', 'valid-lower', 'skill.md'), 'ok')

    const map = await scanInstalledSkills(home)

    expect(map.has('synced')).toBe(false)
    expect(map.has('broken')).toBe(false)
    expect(map.has('file-link')).toBe(false)
    expect(
      map
        .get('valid-lower')
        ?.map((i) => i.agent)
        .sort()
    ).toEqual(CANONICAL_DIR_AGENTS)
  })
})
