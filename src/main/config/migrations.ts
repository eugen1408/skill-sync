import type { Source } from '@shared/domain/source'
import { formatRepoName } from '@shared/domain/gitSource'
import type { Migration } from './ConfigStore'

/**
 * v1 → v2: имена git-источников приводятся к `owner/repo` (`formatRepoName`).
 *
 * Раньше это делал `SourceManager.init()` на **каждом** запуске, из-за чего источник,
 * переименованный пользователем, возвращался к автоимени после перезапуска. Одноразовая
 * миграция чинит исторические записи и больше не трогает выбор пользователя.
 */
export const migrateGitSourceNames: Migration = (raw) => {
  const sources = Array.isArray(raw.sources) ? (raw.sources as Source[]) : []
  return {
    ...raw,
    sources: sources.map((source) => {
      if (source?.type !== 'git' || !source.config?.url) return source
      const name = formatRepoName(source.config.url)
      return name && source.name !== name ? { ...source, name } : source
    }),
    schemaVersion: 2
  }
}

/**
 * Карта миграций конфигурации: ключ — версия, с которой миграция переводит на следующую.
 * Пропуск версии в этой карте = `ConfigStore.migrate` бросает и конфиг пользователя
 * уезжает в бэкап с заменой на дефолт, поэтому карта обязана покрывать все версии до текущей.
 */
export const CONFIG_MIGRATIONS = new Map<number, Migration>([[1, migrateGitSourceNames]])
