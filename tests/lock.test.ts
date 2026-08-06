import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeGlobalLockEntry, updateGlobalLockEntries } from '../src/main/version/lock'

let dir: string
let lockPath: string
const prevXdg = process.env.XDG_STATE_HOME

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'skillsync-lock-'))
  process.env.XDG_STATE_HOME = dir
  mkdirSync(join(dir, 'skills'), { recursive: true })
  lockPath = join(dir, 'skills', '.skill-lock.json')
})
afterEach(() => {
  if (prevXdg === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = prevXdg
  rmSync(dir, { recursive: true, force: true })
})

describe('removeGlobalLockEntry', () => {
  it('удаляет запись skill, сохраняя остальные', async () => {
    writeFileSync(
      lockPath,
      JSON.stringify({ version: 3, skills: { alpha: { source: 'o/r' }, beta: { source: 'o/r' } } })
    )
    await removeGlobalLockEntry('alpha')
    const parsed = JSON.parse(readFileSync(lockPath, 'utf8'))
    expect(parsed.skills).toEqual({ beta: { source: 'o/r' } })
  })

  it('нет записи / нет файла → тихо игнорирует', async () => {
    await expect(removeGlobalLockEntry('ghost')).resolves.toBeUndefined()
    writeFileSync(lockPath, JSON.stringify({ version: 3, skills: { beta: {} } }))
    await removeGlobalLockEntry('ghost')
    expect(JSON.parse(readFileSync(lockPath, 'utf8')).skills).toEqual({ beta: {} })
  })
})

describe('updateGlobalLockEntries', () => {
  const read = (): Record<string, Record<string, unknown>> =>
    JSON.parse(readFileSync(lockPath, 'utf8')).skills

  it('обновляет поля существующей записи, сохраняя атрибуцию', async () => {
    writeFileSync(
      lockPath,
      JSON.stringify({
        version: 3,
        skills: {
          alpha: { source: 'o/r', sourceType: 'github', sourceUrl: 'https://github.com/o/r.git' }
        }
      })
    )
    await updateGlobalLockEntries({ alpha: { skillFolderHash: 'HASH' } })

    expect(read().alpha).toMatchObject({
      source: 'o/r',
      sourceType: 'github',
      sourceUrl: 'https://github.com/o/r.git',
      skillFolderHash: 'HASH'
    })
    expect(read().alpha.updatedAt).toBeTruthy()
  })

  // Регрессия: пустой патч (стратегия без записываемого поля, напр. changelog) всё равно
  // писался — создавалась запись из одного `updatedAt`, без обязательных source/sourceType,
  // и skill терял привязку к источнику, становясь «осиротевшим локальным».
  it('пустой патч ничего не пишет', async () => {
    writeFileSync(lockPath, JSON.stringify({ version: 3, skills: { beta: { source: 'o/r' } } }))
    const before = readFileSync(lockPath, 'utf8')
    await updateGlobalLockEntries({ gamma: {}, delta: {} })
    expect(readFileSync(lockPath, 'utf8')).toBe(before)
  })

  it('не создаёт новую запись без атрибуции', async () => {
    writeFileSync(lockPath, JSON.stringify({ version: 3, skills: {} }))
    await updateGlobalLockEntries({ ghost: { skillFolderHash: 'HASH' } })
    expect(read().ghost).toBeUndefined()
  })

  it('создаёт запись, если патч содержит атрибуцию', async () => {
    writeFileSync(lockPath, JSON.stringify({ version: 3, skills: {} }))
    await updateGlobalLockEntries({
      neo: { source: 'o/r', sourceType: 'github', skillFolderHash: 'H' }
    })
    expect(read().neo).toMatchObject({ source: 'o/r', sourceType: 'github', skillFolderHash: 'H' })
  })

  // Регрессия: read-modify-write не был сериализован, поэтому параллельные задачи
  // (обновление версий + удаление skill) затирали изменения друг друга.
  it('параллельные обновление и удаление не теряют изменений', async () => {
    writeFileSync(
      lockPath,
      JSON.stringify({
        version: 3,
        skills: {
          alpha: { source: 'o/r', sourceType: 'github' },
          beta: { source: 'o/r', sourceType: 'github' }
        }
      })
    )
    await Promise.all([
      updateGlobalLockEntries({ alpha: { ref: 'v2' } }),
      removeGlobalLockEntry('beta'),
      updateGlobalLockEntries({ alpha: { skillFolderHash: 'H2' } })
    ])
    const skills = read()
    expect(skills.beta).toBeUndefined()
    expect(skills.alpha).toMatchObject({ ref: 'v2', skillFolderHash: 'H2', source: 'o/r' })
  })

  it('не оставляет временный файл после записи', async () => {
    writeFileSync(lockPath, JSON.stringify({ version: 3, skills: { alpha: { source: 'o/r' } } }))
    await updateGlobalLockEntries({ alpha: { ref: 'v9' } })
    expect(existsSync(`${lockPath}.tmp`)).toBe(false)
  })
})
