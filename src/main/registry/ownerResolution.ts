import { readdir, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { AgentInstallation } from '@shared/domain/skill'
import type { Source } from '@shared/domain/source'
import type { GitCache } from '../sources/gitCache'
import { resolveSourceSkillDir } from '../installer/paths'
import { computeFolderHash, SKIP_DIRS } from '../version/ports'
import type { SkillAttribution } from './lockAttribution'

export interface OwnerCandidate {
  source: Source
  sourceRef: string
}

/**
 * Определяет единственный источник-владелец, когда один и тот же установленный skill
 * присутствует сразу в нескольких подключённых источниках:
 * 1. Симлинк установленного каталога ведёт внутрь локального источника.
 * 2. Явно запомненный владелец после установки/обновления из приложения (`explicitOwnerId`).
 * 3. Точное совпадение хэша файлов с каталогом источника.
 * 4. Наибольшее совпадение набора относительных путей файлов (для локально правленых копий).
 * 5. Совпадение URL с записью `.skill-lock.json`.
 * 6. Первый кандидат в списке (fallback).
 */
export async function pickInstalledOwner(
  installations: AgentInstallation[],
  candidates: OwnerCandidate[],
  explicitOwnerId: string | undefined,
  lockAttr: SkillAttribution | undefined,
  gitCache?: Pick<GitCache, 'existingDir'>
): Promise<string> {
  const installPath = installations[0]?.installPath
  if (installPath) {
    const symlinkOwner = await matchLocalSymlink(installPath, candidates)
    if (symlinkOwner) return symlinkOwner
  }

  if (explicitOwnerId && candidates.some((c) => c.source.id === explicitOwnerId)) {
    return explicitOwnerId
  }

  if (installPath) {
    const dirs = await resolveCandidateDirs(candidates, gitCache)
    const hashOwner = await matchExactHash(installPath, dirs)
    if (hashOwner) return hashOwner

    const overlapOwner = await matchFileOverlap(installPath, dirs)
    if (overlapOwner) return overlapOwner
  }

  if (lockAttr?.sourceKind === 'git' && lockAttr.sourceUrl) {
    const byLock = candidates.find(
      (c) => c.source.type === 'git' && c.source.config.url === lockAttr.sourceUrl
    )
    if (byLock) return byLock.source.id
  }

  return candidates[0].source.id
}

async function matchLocalSymlink(
  installPath: string,
  candidates: OwnerCandidate[]
): Promise<string | null> {
  const realInstall = await realpath(installPath).catch(() => null)
  if (!realInstall) return null

  for (const c of candidates) {
    if (c.source.type !== 'local' || !c.source.config.localPath) continue
    const realBase = await realpath(c.source.config.localPath).catch(() => null)
    if (!realBase) continue
    if (realInstall === realBase || realInstall.startsWith(realBase + sep)) {
      return c.source.id
    }
  }
  return null
}

interface CandidateDir {
  sourceId: string
  dir: string
}

async function resolveCandidateDirs(
  candidates: OwnerCandidate[],
  gitCache?: Pick<GitCache, 'existingDir'>
): Promise<CandidateDir[]> {
  const out: CandidateDir[] = []
  for (const c of candidates) {
    try {
      if (c.source.type === 'local' && c.source.config.localPath) {
        out.push({
          sourceId: c.source.id,
          dir: resolveSourceSkillDir(c.source.config.localPath, c.sourceRef)
        })
      } else if (c.source.type === 'git' && gitCache) {
        const cloneDir = await gitCache.existingDir(c.source)
        if (cloneDir) {
          out.push({
            sourceId: c.source.id,
            dir: resolveSourceSkillDir(cloneDir, c.sourceRef)
          })
        }
      }
    } catch {
      // Игнорируем некорректный sourceRef у кандидата
    }
  }
  return out
}

async function matchExactHash(installPath: string, dirs: CandidateDir[]): Promise<string | null> {
  const installHash = await computeFolderHash(installPath).catch(() => null)
  if (!installHash) return null

  for (const { sourceId, dir } of dirs) {
    const hash = await computeFolderHash(dir).catch(() => null)
    if (hash && hash === installHash) return sourceId
  }
  return null
}

async function matchFileOverlap(installPath: string, dirs: CandidateDir[]): Promise<string | null> {
  const installedFiles = await collectRelFiles(installPath)
  if (installedFiles.size === 0) return null

  let bestId: string | null = null
  let bestScore = 0
  let tie = false

  for (const { sourceId, dir } of dirs) {
    const candFiles = await collectRelFiles(dir)
    if (candFiles.size === 0) continue

    let intersection = 0
    for (const f of installedFiles) {
      if (candFiles.has(f)) intersection += 1
    }
    const union = installedFiles.size + candFiles.size - intersection
    const score = union > 0 ? intersection / union : 0

    if (score > bestScore) {
      bestScore = score
      bestId = sourceId
      tie = false
    } else if (score === bestScore && score > 0) {
      tie = true
    }
  }

  return !tie && bestScore > 0 ? bestId : null
}

async function collectRelFiles(root: string): Promise<Set<string>> {
  const files = new Set<string>()
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null)
    if (!entries) return
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        await walk(full)
      } else if (entry.isFile()) {
        files.add(relative(root, full).split(sep).join('/'))
      }
    }
  }
  await walk(root)
  return files
}
