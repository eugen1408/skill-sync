import type { CatalogEntry } from '@shared/domain/skill'
import type { Source, SourceType } from '@shared/domain/source'

/**
 * Общие фабрики тестовых данных. До этого запись каталога собиралась вручную в четырёх
 * файлах, а JobContext — в двух: добавление поля в тип ломало тесты по одному.
 */
export function makeCatalogEntry(over: Partial<CatalogEntry> = {}): CatalogEntry {
  const name = over.name ?? 'alpha'
  return {
    id: over.id ?? `s1:${name}`,
    name,
    description: null,
    sourceId: 's1',
    sourceType: 'git',
    installed: false,
    installations: [],
    latestVersion: null,
    hasUpdate: false,
    lastCheckedAt: null,
    updateStatus: 'not_installed',
    sourceRef: name,
    installs: null,
    ...over
  }
}

export function makeSource(
  over: Partial<Omit<Source, 'config'>> & {
    config?: Partial<Source['config']>
  } = {}
): Source {
  const type: SourceType = over.type ?? 'git'
  return {
    id: over.id ?? 's1',
    type,
    name: over.name ?? 'o/repo',
    enabled: true,
    lastIndexedAt: null,
    status: 'ok',
    lastError: null,
    ...over,
    config: {
      url: type === 'git' ? 'https://github.com/o/repo' : null,
      ref: null,
      subpath: null,
      authMode: type === 'git' ? 'https' : null,
      localPath: type === 'local' ? '/tmp/skills' : null,
      watch: false,
      ...over.config
    }
  }
}
