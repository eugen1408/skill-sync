import { describe, it, expect, afterEach, vi } from 'vitest'
import { applyGithubTokenEnv, GITHUB_TOKEN_KEY } from '../src/main/secrets/env'

const PROXY_KEYS = ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy'] as const

/**
 * Модуль снимает снапшот унаследованных значений при импорте, поэтому каждый кейс
 * поднимает его заново с нужным окружением.
 */
async function freshApplyProxy(
  env: Partial<Record<(typeof PROXY_KEYS)[number], string>>
): Promise<(url: string | null) => void> {
  for (const key of PROXY_KEYS) delete process.env[key]
  Object.assign(process.env, env)
  vi.resetModules()
  return (await import('../src/main/net/proxy')).applyProxy
}

afterEach(() => {
  for (const key of PROXY_KEYS) delete process.env[key]
  applyGithubTokenEnv(null)
})

describe('applyProxy', () => {
  it('выставляет переменные окружения прокси', async () => {
    const applyProxy = await freshApplyProxy({})
    applyProxy('http://proxy.local:8080')
    for (const key of PROXY_KEYS) expect(process.env[key]).toBe('http://proxy.local:8080')
  })

  it('без унаследованного прокси выключение удаляет переменные', async () => {
    const applyProxy = await freshApplyProxy({})
    applyProxy('http://proxy.local:8080')
    applyProxy(null)
    for (const key of PROXY_KEYS) expect(process.env[key]).toBeUndefined()
  })

  // Регрессия: выключение прокси в настройках делало `delete process.env.HTTPS_PROXY` и
  // стирало корпоративную переменную, с которой запустили приложение — git и CLI теряли
  // сеть до перезапуска. Своё значение снимаем, унаследованное возвращаем.
  it('унаследованный прокси восстанавливается при выключении', async () => {
    const applyProxy = await freshApplyProxy({ HTTPS_PROXY: 'http://corp:3128' })
    applyProxy('http://proxy.local:8080')
    expect(process.env.HTTPS_PROXY).toBe('http://proxy.local:8080')

    applyProxy(null)
    expect(process.env.HTTPS_PROXY).toBe('http://corp:3128')
    // Не унаследованные ключи именно удаляются, а не остаются от нашей настройки.
    expect(process.env.HTTP_PROXY).toBeUndefined()
  })

  it('пустую строку трактует как отсутствие прокси', async () => {
    const applyProxy = await freshApplyProxy({})
    applyProxy('   ')
    expect(process.env.HTTPS_PROXY).toBeUndefined()
  })
})

describe('applyGithubTokenEnv', () => {
  it('устанавливает и очищает GITHUB_TOKEN/GH_TOKEN', () => {
    applyGithubTokenEnv('ghp_test')
    expect(process.env.GITHUB_TOKEN).toBe('ghp_test')
    expect(process.env.GH_TOKEN).toBe('ghp_test')

    applyGithubTokenEnv(null)
    expect(process.env.GITHUB_TOKEN).toBeUndefined()
    expect(process.env.GH_TOKEN).toBeUndefined()
  })

  it('экспортирует стабильный ключ', () => {
    expect(GITHUB_TOKEN_KEY).toBe('githubToken')
  })
})
