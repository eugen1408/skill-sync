import type { CatalogEntry } from '@shared/domain/skill'
import type { Source } from '@shared/domain/source'
import type { LockEntry, ResolveContext } from '../version'
import { parseOfficialRef } from '../version'
import { resolveSourceSkillDir } from '../installer/paths'

function joinParts(parts: (string | null | undefined)[]): string | null {
  const filtered = parts.filter((p): p is string => Boolean(p) && p !== '.')
  return filtered.length > 0 ? filtered.join('/') : null
}

/** Для official-источника извлекает GitHub-репозиторий из sourceRef вида `owner/repo@slug`. */
function officialRepoUrl(sourceRef: string): string | null {
  const ref = parseOfficialRef(sourceRef)
  return ref ? `https://github.com/${ref.ownerRepo}` : null
}

/**
 * Строит ResolveContext для Version Resolver из записи каталога и её источника.
 * Приоритет источника данных о репозитории: запись `.skill-lock.json` (её пишет CLI
 * с реальными sourceUrl/skillPath/ref) → для official выведенный из sourceRef GitHub-URL
 * → конфиг источника.
 */
export function buildResolveContext(
  entry: CatalogEntry,
  source: Source | undefined,
  lockEntry: LockEntry | null,
  /** Каталог локального клона git-источника (root), если он уже существует. */
  gitLocalDir: string | null = null
): ResolveContext {
  const installPath = entry.installations[0]?.installPath ?? null

  const repoUrl =
    source?.type === 'git'
      ? (source.config.url ?? lockEntry?.sourceUrl ?? null)
      : (lockEntry?.sourceUrl ??
        (source?.type === 'official' ? officialRepoUrl(entry.sourceRef) : null))

  const ref =
    source?.type === 'git'
      ? (source.config.ref ?? lockEntry?.ref ?? null)
      : (lockEntry?.ref ?? source?.config.ref ?? null)

  // Для подключённого git-источника путь берём из его конфига (чтобы проверка и обновление
  // смотрели на один и тот же репозиторий); для official — из lock.
  const skillPath =
    source?.type === 'git'
      ? joinParts([source.config.subpath, entry.sourceRef, 'SKILL.md'])
      : (lockEntry?.skillPath ?? null)

  const localPath =
    source?.type === 'local' && source.config.localPath
      ? resolveSourceSkillDir(source.config.localPath, entry.sourceRef)
      : null

  return {
    skillId: entry.id,
    sourceType: entry.sourceType,
    installPath,
    lockEntry,
    repo: { url: repoUrl, ref, skillPath, localDir: gitLocalDir },
    localPath
  }
}
