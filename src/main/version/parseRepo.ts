/**
 * Относительный каталог папки skill из `skillPath` lock-файла: `a/b/SKILL.md` → `a/b`,
 * корень (`SKILL.md`) → null. Бэкслеши нормализуются (Windows-записи CLI).
 *
 * Раньше это правило было трижды переписано (lockAttribution, version/ports,
 * strategies/skillFolderHash) с разной обработкой краевых случаев. Сентинел для «корня»
 * оставлен вызывающей стороне — именно из-за него копии и разошлись.
 */
export function skillFolderPath(skillPath: string | null | undefined): string | null {
  if (!skillPath) return null
  const dir = skillPath
    .replace(/\\/g, '/')
    .replace(/\/?SKILL\.md$/i, '')
    .replace(/\/$/, '')
  return dir || null
}

export interface OfficialRef {
  /** `owner/repo` (для skills.sh — репозиторий-источник записи каталога). */
  ownerRepo: string
  /** Идентификатор skill внутри репозитория. */
  slug: string
}

/**
 * Разбирает official `sourceRef` вида `owner/repo@slug`.
 *
 * Раньше это делали три разных регулярки (ipc/register, update/resolveContext,
 * UpdateEngine.maybeDemoteOfficial), расходившиеся на краевых случаях: одна принимала любую
 * левую часть (и `installed@foo` превращался в ссылку на skills.sh), другая не допускала
 * вложенных путей. Единое правило: слева минимум один `/`, режем по последнему `@`.
 */
export function parseOfficialRef(sourceRef: string | null | undefined): OfficialRef | null {
  if (!sourceRef) return null
  const at = sourceRef.lastIndexOf('@')
  if (at <= 0 || at === sourceRef.length - 1) return null
  const ownerRepo = sourceRef.slice(0, at)
  const slug = sourceRef.slice(at + 1)
  if (!/^[^@\s]+\/[^@\s]+$/.test(ownerRepo)) return null
  if (/[\s]/.test(slug)) return null
  return { ownerRepo, slug }
}

export interface RepoRef {
  owner: string
  repo: string
}

/**
 * Извлекает owner/repo из GitHub-URL или shorthand.
 * Поддержка: https://github.com/o/r(.git), git@github.com:o/r.git, o/r.
 */
export function parseGithubRepo(url: string | null): RepoRef | null {
  if (!url) return null
  const trimmed = url.trim()

  const ssh = /^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/i.exec(trimmed)
  if (ssh) return { owner: ssh[1], repo: ssh[2] }

  const https = /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?(?:\/.*)?$/i.exec(trimmed)
  if (https) return { owner: https[1], repo: https[2] }

  const shorthand = /^([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(trimmed)
  if (shorthand) return { owner: shorthand[1], repo: shorthand[2] }

  return null
}
