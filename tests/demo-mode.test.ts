// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import type { IpcApi } from '@shared/ipc/contract'
import { wrapApiForDemo } from '../src/renderer/src/lib/demo'
import { makeCatalogEntry, makeSource } from './helpers/fixtures'

const REAL_NAME = 'pybotx'
const REAL_REF = 'skills/pybotx'

function realApi(): IpcApi {
  const entry = makeCatalogEntry({
    id: 's1:pybotx',
    name: REAL_NAME,
    sourceId: 's1',
    sourceRef: REAL_REF
  })
  return {
    catalog: {
      query: vi.fn(async () => ({ items: [entry], total: 1, page: 0, pageSize: 100 })),
      get: vi.fn(async () => entry),
      audit: vi.fn(async () => null),
      officialUrl: vi.fn(async () => null),
      readme: vi.fn(async () => null),
      canonicalPath: vi.fn(async () => null),
      repoUrl: vi.fn(async () => null),
      sourcePath: vi.fn(async () => null),
      refreshIndex: vi.fn(async () => {})
    },
    source: {
      list: vi.fn(async () => [makeSource({ id: 's1', name: 'clouds/llm-skill-pybotx' })]),
      listSkills: vi.fn(async () => []),
      hideSkill: vi.fn(async () => {}),
      restoreHiddenSkills: vi.fn(async () => {})
    },
    install: {
      previewInstall: vi.fn(async () => ({
        skillName: REAL_NAME,
        canonicalPath: `/Users/realuser/.agents/skills/${REAL_NAME}`,
        ops: [
          {
            agent: null,
            action: 'copy-canonical' as const,
            path: `/Users/realuser/.agents/skills/${REAL_NAME}`,
            target: null,
            replacesRealFolder: false
          }
        ],
        replacesRealFolders: false
      })),
      previewReconcile: vi.fn(async () => ({
        addedAgents: ['cursor'],
        removedAgents: [],
        skillCount: 1,
        ops: [
          {
            agent: 'cursor',
            skill: REAL_NAME,
            action: 'link' as const,
            fromPath: `/Users/realuser/.agents/skills/${REAL_NAME}`,
            toPath: `/Users/realuser/.cursor/skills/${REAL_NAME}`,
            replacesRealFolder: false
          }
        ]
      }))
    }
  } as unknown as IpcApi
}

/**
 * Регрессия: обёртка демо-режима не покрывала previewInstall/previewReconcile и операции
 * по имени skill, поэтому в диалоге подтверждения показывались настоящие имена и пути,
 * а «скрыть skill» писало в конфиг демо-имя.
 */
describe('wrapApiForDemo', () => {
  it('previewInstall не отдаёт настоящее имя и домашний путь', async () => {
    const api = wrapApiForDemo(realApi())
    const preview = await api.install.previewInstall({
      skillId: 's1:pybotx',
      sourceId: 's1',
      sourceRef: REAL_REF,
      targetAgents: [],
      scope: 'global',
      force: false
    })
    const dump = JSON.stringify(preview)
    expect(preview.skillName).not.toBe(REAL_NAME)
    expect(dump).not.toContain(REAL_NAME)
    expect(dump).not.toContain('realuser')
  })

  it('previewReconcile маскирует имена skills и пути', async () => {
    const api = wrapApiForDemo(realApi())
    const preview = await api.install.previewReconcile({
      previousAgents: [],
      nextAgents: ['cursor'],
      scope: 'global'
    })
    const dump = JSON.stringify(preview)
    expect(dump).not.toContain(REAL_NAME)
    expect(dump).not.toContain('realuser')
    expect(preview.addedAgents).toEqual(['cursor'])
  })

  it('hideSkill получает настоящее имя, а не демо-имя', async () => {
    const real = realApi()
    const api = wrapApiForDemo(real)
    const page = await api.catalog.query({
      text: null,
      sourceIds: null,
      statuses: [],
      sort: 'name-asc',
      page: 0,
      pageSize: 100
    })
    const shown = page.items[0]
    expect(shown.name).not.toBe(REAL_NAME)

    await api.source.hideSkill('s1', shown.name)
    expect(real.source.hideSkill).toHaveBeenCalledWith('s1', REAL_NAME)
  })

  it('каталог не показывает skills источников, скрытых демо-режимом', async () => {
    const real = realApi()
    real.source.list = vi.fn(async () => [makeSource({ id: 'other', name: 'x' })])
    const api = wrapApiForDemo(real)
    const page = await api.catalog.query({
      text: null,
      sourceIds: null,
      statuses: [],
      sort: 'name-asc',
      page: 0,
      pageSize: 100
    })
    expect(page.items).toEqual([])
    expect(page.total).toBe(0)
  })
})
