import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { LockEntry } from './types'
import { logger } from '../logger'
import { KeyedQueue } from '../util/keyedQueue'
import { globalLockPath } from '../agentPaths'

interface LockFile {
  version?: number
  skills?: Record<string, LockEntry>
}

export { globalLockPath }

async function readLockFile(path: string): Promise<Record<string, LockEntry>> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as LockFile
    return parsed.skills ?? {}
  } catch {
    return {}
  }
}

export function readGlobalLock(): Promise<Record<string, LockEntry>> {
  return readLockFile(globalLockPath())
}

export function readLocalLock(projectDir: string): Promise<Record<string, LockEntry>> {
  return readLockFile(join(projectDir, 'skills-lock.json'))
}

/**
 * Сериализация модификаций глобального lock: читаем-меняем-пишем два разных места
 * (удаление записи и обновление версий), и параллельные задачи обновления затирали
 * изменения друг друга (lost update). Очередь по пути файла делает RMW атомарным
 * внутри процесса; сама запись — через temp + rename, чтобы внешний `skills` CLI
 * никогда не увидел половину файла.
 */
const lockQueue = new KeyedQueue()

async function mutateGlobalLock(
  mutate: (file: LockFile) => boolean,
  onError: (err: unknown) => void
): Promise<void> {
  const path = globalLockPath()
  await lockQueue.run(path, async () => {
    let parsed: LockFile
    try {
      parsed = JSON.parse(await readFile(path, 'utf8')) as LockFile
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        onError(err)
        return
      }
      parsed = { version: 3, skills: {} }
    }
    if (!parsed.skills) parsed.skills = {}
    if (!mutate(parsed)) return

    const tmp = `${path}.tmp`
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(tmp, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
      await rename(tmp, path)
    } catch (err) {
      onError(err)
    }
  })
}

/**
 * Удаляет запись skill из глобального lock CLI (best-effort). Нужна при удалении skill,
 * чтобы он не оставался в `.skill-lock.json` как «установленный». Тихо игнорирует отсутствие.
 */
export function removeGlobalLockEntry(skillName: string): Promise<void> {
  return mutateGlobalLock(
    (file) => {
      if (!file.skills || !(skillName in file.skills)) return false
      delete file.skills[skillName]
      return true
    },
    // Файла нет / не читается / не пишется — не критично для удаления.
    () => {}
  )
}

/** Находит запись skill сначала в локальном (если задан projectDir), затем в глобальном lock. */
export async function findLockEntry(
  skillName: string,
  projectDir?: string
): Promise<LockEntry | null> {
  if (projectDir) {
    const local = await readLocalLock(projectDir)
    if (local[skillName]) return local[skillName]
  }
  const global = await readGlobalLock()
  return global[skillName] ?? null
}

/**
 * Обновляет поля записей skills в глобальном lock CLI. Создаёт запись, если её не было.
 *
 * Пустые патчи отбрасываются: иначе для skill, версию которого не определила ни одна
 * стратегия с записываемым полем, создавалась запись из одного `updatedAt` — без
 * `source`/`sourceType` (они обязательны в LockEntry), и такой skill терял привязку
 * к источнику, превращаясь в «осиротевший локальный».
 */
export function updateGlobalLockEntries(
  patches: Record<string, Partial<LockEntry>>
): Promise<void> {
  const meaningful = Object.entries(patches).filter(
    ([, patch]) => patch && Object.keys(patch).length > 0
  )
  if (meaningful.length === 0) return Promise.resolve()

  return mutateGlobalLock(
    (file) => {
      const now = new Date().toISOString()
      for (const [skillName, patch] of meaningful) {
        const existing = file.skills![skillName]
        // Новую запись без атрибуции не создаём — она бесполезна и ломает attribution.
        if (!existing && !patch.source && !patch.sourceType) {
          logger.warn(`Пропущен lock-патч без атрибуции для нового skill: ${skillName}`)
          continue
        }
        file.skills![skillName] = {
          ...(existing ?? ({} as LockEntry)),
          ...patch,
          updatedAt: now
        }
      }
      return true
    },
    (err) => logger.warn('Не удалось обновить глобальный lock файл', err)
  )
}
