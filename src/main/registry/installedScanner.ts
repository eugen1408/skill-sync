import { readdir, lstat, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { KNOWN_AGENTS } from '@shared/domain/agent'
import type { AgentInstallation } from '@shared/domain/skill'
import { normalizeSkillKey } from '@shared/domain/skill'
import { readGlobalLock } from '../version/lock'
import { resolveGlobalAgentSkillsDir } from '../agentPaths'
import { SKILL_MANIFEST_NAMES } from '../sources/skillDiscovery'

/**
 * Проверяет, что путь ведёт к каталогу skill, содержащему файл манифеста `SKILL.md`
 * (или `skill.md`). Отсеивает служебные и посторонние папки (например, `synced`),
 * битые симлинки и симлинки на файлы.
 */
async function isSkillDir(dir: string, cache: Map<string, boolean>): Promise<boolean> {
  const cached = cache.get(dir)
  if (cached !== undefined) return cached

  let found = false
  for (const name of SKILL_MANIFEST_NAMES) {
    const info = await stat(join(dir, name)).catch(() => null)
    if (info?.isFile()) {
      found = true
      break
    }
  }
  cache.set(dir, found)
  return found
}

/**
 * Обнаруживает установленные skills по глобальным каталогам известных агентов (эпик Q-01).
 * Каталоги берутся из `agent.globalDir` (сверены с CLI). Возвращает карту:
 * нормализованное имя skill → список установок по агентам. Учитываются обычные каталоги
 * и симлинки (модель CLI `.agents/skills`). Один и тот же агент может делить каталог с другим
 * (напр. универсальный `.agents/skills`) — дедуплицируем по (agent, skill).
 */
export async function scanInstalledSkills(
  home: string = homedir()
): Promise<Map<string, AgentInstallation[]>> {
  const lock = await readGlobalLock()
  const result = new Map<string, AgentInstallation[]>()
  const seen = new Set<string>()
  const validDirCache = new Map<string, boolean>()

  for (const agent of KNOWN_AGENTS) {
    if (!agent.globalDir) continue
    const skillsDir = resolveGlobalAgentSkillsDir(agent, home)
    const entries = await readdir(skillsDir, { withFileTypes: true }).catch(() => null)
    if (!entries) continue

    const cleanDir = skillsDir.endsWith('/') ? skillsDir.slice(0, -1) : skillsDir
    const dirStat = await lstat(cleanDir).catch(() => null)
    const parentIsSymlink = dirStat?.isSymbolicLink() ?? false

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      if (entry.name.startsWith('.')) continue // служебные каталоги (напр. .system)
      const key = normalizeSkillKey(entry.name)
      if (!key) continue
      const dedupeKey = `${agent.id}::${key}`
      if (seen.has(dedupeKey)) continue
      const installPath = join(skillsDir, entry.name)
      if (!(await isSkillDir(installPath, validDirCache))) continue
      seen.add(dedupeKey)
      const rec = lock[entry.name]
      const installation: AgentInstallation = {
        agent: agent.id,
        // Глобальный lock CLI хранит не `ref`, а `skillFolderHash` (GitHub tree SHA папки);
        // используем его как версию установки, когда явного ref нет (иначе поле всегда пустое).
        installedVersion: rec?.ref || rec?.skillFolderHash || null,
        installPath,
        isSymlink: entry.isSymbolicLink() || parentIsSymlink
      }
      const list = result.get(key)
      if (list) list.push(installation)
      else result.set(key, [installation])
    }
  }

  return result
}
