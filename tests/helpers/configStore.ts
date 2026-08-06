import type { AppConfig } from '@shared/domain/config'
import { defaultConfig } from '@shared/domain/config'
import type { ConfigStore } from '../../src/main/config/ConfigStore'

type Section = keyof Omit<AppConfig, 'schemaVersion' | 'sources'>

/** Частичный патч поверх `defaultConfig()`: секции мержатся, а не заменяются. */
export type ConfigOverrides = Partial<{
  [K in Section]: Partial<AppConfig[K]>
}> &
  Partial<Pick<AppConfig, 'sources'>>

/**
 * Тестовый двойник ConfigStore на базе `defaultConfig()`.
 *
 * Важно строить именно от дефолта: раньше каждый тест собирал объект руками из двух-трёх
 * полей и приводил его через `as never`, поэтому добавление новой секции (напр. `ui.language`
 * в UpdateEngine) валило тесты вместо продакшена — сам ConfigStore всегда отдаёт полный конфиг.
 */
export function fakeConfigStore(overrides: ConfigOverrides = {}): ConfigStore {
  const { sources, ...sections } = overrides
  let config: AppConfig = { ...defaultConfig() }
  if (sources) config.sources = sources
  for (const key of Object.keys(sections) as Section[]) {
    config = { ...config, [key]: { ...config[key], ...sections[key] } }
  }

  return {
    get: () => config,
    update: (patch: Partial<AppConfig>) => {
      config = { ...config, ...patch }
      return config
    }
  } as unknown as ConfigStore
}
