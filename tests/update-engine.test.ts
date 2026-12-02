import { describe, it, expect, vi } from 'vitest'
import { NotificationCenter } from '../src/main/notifications/NotificationCenter'
import { UpdateEngine } from '../src/main/update/UpdateEngine'
import { buildResolveContext } from '../src/main/update/resolveContext'
import type { AppNotification } from '../src/shared/domain/notification'
import type { CatalogEntry, VersionInfo } from '../src/shared/domain/skill'
import type { Source } from '../src/shared/domain/source'
import type { InstallResult } from '../src/shared/domain/install'
import type { JobContext } from '../src/main/jobs/JobRunner'
import { fakeConfigStore } from './helpers/configStore'
import { makeCatalogEntry, makeSource } from './helpers/fixtures'
import { makeJobContext } from './helpers/job'

// -- NotificationCenter --

describe('NotificationCenter', () => {
  function make() {
    const emitted: AppNotification[] = []
    const native: AppNotification[] = []
    const nc = new NotificationCenter({
      emit: (n) => emitted.push(n),
      nativeNotify: (n) => native.push(n)
    })
    return { nc, emitted, native }
  }

  it('добавляет, эмитит и шлёт нативно; ведёт историю и unread', () => {
    const { nc, emitted, native } = make()
    const n = nc.add({ type: 'update_success', title: 'T', message: 'M' })
    expect(n).not.toBeNull()
    expect(emitted).toHaveLength(1)
    expect(native).toHaveLength(1)
    expect(nc.unreadCount()).toBe(1)
    nc.markRead(n!.id)
    expect(nc.unreadCount()).toBe(0)
    nc.clear()
    expect(nc.list()).toHaveLength(0)
  })

  it('дедуплицирует по ключу', () => {
    const { nc } = make()
    const a = nc.add({ type: 'update_available', title: 'T', message: 'M', skillId: 's' }, 'v2')
    const b = nc.add({ type: 'update_available', title: 'T', message: 'M', skillId: 's' }, 'v2')
    expect(a).not.toBeNull()
    expect(b).toBeNull()
  })
})

// -- buildResolveContext --

describe('buildResolveContext', () => {
  it('для git собирает skillPath из subpath + sourceRef + SKILL.md', () => {
    const entry = mkEntry({ sourceType: 'git', sourceRef: 'skills/alpha' })
    const source = mkSource('git', { url: 'https://github.com/o/r', subpath: 'pkg', ref: 'main' })
    const ctx = buildResolveContext(entry, source, null)
    expect(ctx.repo.skillPath).toBe('pkg/skills/alpha/SKILL.md')
    expect(ctx.repo.url).toBe('https://github.com/o/r')
    expect(ctx.localPath).toBeNull()
  })

  it('для local собирает localPath из каталога + sourceRef', () => {
    const entry = mkEntry({ sourceType: 'local', sourceRef: 'alpha' })
    const source = mkSource('local', { localPath: '/src' })
    const ctx = buildResolveContext(entry, source, null)
    expect(ctx.localPath).toBe('/src/alpha')
    expect(ctx.repo.skillPath).toBeNull()
  })

  it('для official берёт репозиторий/путь из lock (CLI-установка)', () => {
    const entry = mkEntry({ sourceType: 'official', sourceRef: 'vercel-labs/agent-skills@react' })
    const source = mkSource('official', { url: 'https://skills.sh' })
    const ctx = buildResolveContext(entry, source, {
      source: 'vercel-labs/agent-skills',
      sourceType: 'github',
      sourceUrl: 'https://github.com/vercel-labs/agent-skills',
      skillPath: 'skills/react/SKILL.md',
      ref: 'main',
      skillFolderHash: 'H'
    })
    expect(ctx.repo.url).toBe('https://github.com/vercel-labs/agent-skills')
    expect(ctx.repo.skillPath).toBe('skills/react/SKILL.md')
    expect(ctx.repo.ref).toBe('main')
  })

  it('для official без lock выводит GitHub-URL из sourceRef (owner/repo@slug)', () => {
    const entry = mkEntry({ sourceType: 'official', sourceRef: 'owner/repo@slug' })
    const source = mkSource('official', { url: 'https://skills.sh' })
    const ctx = buildResolveContext(entry, source, null)
    expect(ctx.repo.url).toBe('https://github.com/owner/repo')
  })

  it('прокидывает каталог локального клона git в repo.localDir', () => {
    const entry = mkEntry({ sourceType: 'git', sourceRef: 'alpha' })
    const source = mkSource('git', { url: 'https://github.com/o/r' })
    const ctx = buildResolveContext(entry, source, null, '/cache/o-r')
    expect(ctx.repo.localDir).toBe('/cache/o-r')
  })

  it('для git-источника приоритет у конфига источника над сторонней записью в lock', () => {
    const entry = mkEntry({ sourceType: 'git', sourceRef: 'skills/gitlab-cli-skills' })
    const source = mkSource('git', {
      url: 'git@git.skbkontur.ru:mobile/claw-workspace.git',
      ref: 'main'
    })
    const ctx = buildResolveContext(entry, source, {
      source: 'other/repo',
      sourceType: 'github',
      sourceUrl: 'https://github.com/other/repo.git',
      skillPath: 'other/SKILL.md',
      ref: 'old'
    })
    expect(ctx.repo.url).toBe('git@git.skbkontur.ru:mobile/claw-workspace.git')
    expect(ctx.repo.skillPath).toBe('skills/gitlab-cli-skills/SKILL.md')
    expect(ctx.repo.ref).toBe('main')
  })
})

// -- UpdateEngine --

interface FakeRunner {
  start: (
    kind: string,
    exec: (ctx: JobContext) => Promise<unknown>
  ) => { jobId: string; promise: Promise<unknown> }
  last: Promise<unknown> | null
}

function fakeRunner(): FakeRunner {
  const ctx: JobContext = makeJobContext()
  const r: FakeRunner = {
    last: null,
    start(_kind, exec) {
      const promise = exec(ctx)
      r.last = promise
      return { jobId: 'j', promise }
    }
  }
  return r
}

describe('UpdateEngine', () => {
  function build(entry: CatalogEntry, info: VersionInfo, installResult: InstallResult) {
    const runner = fakeRunner()
    const applied: Array<{ id: string; info: VersionInfo }> = []
    const emittedNotifs: AppNotification[] = []
    const notifications = new NotificationCenter({ emit: (n) => emittedNotifs.push(n) })
    const checked = vi.fn()

    const deps = {
      jobRunner: runner as never,
      sourceManager: {
        get: () => mkSource('git', { url: 'https://github.com/o/r' }),
        onIndexed: () => () => {}
      } as never,
      skillRegistry: {
        query: () => ({ items: [entry], total: 1, page: 0, pageSize: 100 }),
        get: () => entry,
        applyVersion: (id: string, i: VersionInfo) => applied.push({ id, info: i })
      } as never,
      installer: {
        startInstall: () => ({ jobId: 'i', promise: Promise.resolve(installResult) })
      } as never,
      resolver: { resolve: async () => info } as never,
      gitCache: { existingDir: async () => null, ensure: async () => '/clone' } as never,
      officialCatalog: { repoPublished: async () => null } as never,
      auditService: { get: async () => ({ worstRisk: 'low' }) } as never,
      notifications,
      configStore: fakeConfigStore({
        update: { watchLocalSources: false },
        install: { targetAgents: ['claude-code'], scope: 'global' }
      }),
      onChecked: checked
    }
    return { engine: new UpdateEngine(deps), runner, applied, emittedNotifs, checked }
  }

  it('checkAll резолвит версии, пишет в Registry и уведомляет о новой версии', async () => {
    const entry = mkEntry({ installed: true })
    const info: VersionInfo = {
      installedVersion: 'v1',
      latestVersion: 'v2',
      hasUpdate: true,
      resolvedBy: 'gitTag',
      unknown: false
    }
    const { engine, runner, applied, emittedNotifs, checked } = build(
      entry,
      info,
      okResult(entry.id)
    )

    engine.checkAll()
    await runner.last

    expect(applied[0]).toMatchObject({ id: entry.id })
    expect(applied[0].info.hasUpdate).toBe(true)
    expect(emittedNotifs.some((n) => n.type === 'update_available')).toBe(true)
    expect(checked).toHaveBeenCalledWith(expect.objectContaining({ updatesAvailable: 1 }))
  })

  it('runAll переустанавливает обновляемые и уведомляет об успехе', async () => {
    const entry = mkEntry({ installed: true, hasUpdate: true })
    const info: VersionInfo = {
      installedVersion: 'v1',
      latestVersion: 'v2',
      hasUpdate: true,
      resolvedBy: 'gitTag',
      unknown: false
    }
    const { engine, runner, emittedNotifs } = build(entry, info, okResult(entry.id))

    engine.runAll()
    const summary = (await runner.last) as { ok: number }

    expect(summary.ok).toBe(1)
    expect(emittedNotifs.some((n) => n.type === 'update_success')).toBe(true)
  })

  it('runAll не трогает skills без обновления (фильтр hasUpdate)', async () => {
    const entry = mkEntry({ installed: true, hasUpdate: false })
    const info: VersionInfo = {
      installedVersion: 'v1',
      latestVersion: 'v1',
      hasUpdate: false,
      resolvedBy: 'gitTag',
      unknown: false
    }
    const { engine, runner, emittedNotifs } = build(entry, info, okResult(entry.id))

    engine.runAll()
    const summary = (await runner.last) as { ok: number; failed: number; skipped: number }

    expect(summary).toEqual({ ok: 0, failed: 0, skipped: 0 })
    expect(emittedNotifs.some((n) => n.type === 'update_success')).toBe(false)
  })

  it('checkAll ждёт waitIdle() реестра перед чтением installedEntries', async () => {
    const oldEntry = mkEntry({ id: 'installed:esmp', name: 'esmp', sourceId: 'installed' })
    const newEntry = mkEntry({ id: 'local1:esmp', name: 'esmp', sourceId: 'local1' })
    let current = oldEntry
    let resolveIdle!: () => void
    const idlePromise = new Promise<void>((r) => {
      resolveIdle = r
    })

    const runner = fakeRunner()
    const applied: Array<{ id: string; info: VersionInfo }> = []
    const engine = new UpdateEngine({
      jobRunner: runner as never,
      sourceManager: { get: () => mkSource('local', {}), onIndexed: () => () => {} } as never,
      skillRegistry: {
        waitIdle: () => idlePromise,
        query: () => ({ items: [current], total: 1, page: 0, pageSize: 100 }),
        get: () => current,
        applyVersion: (id: string, info: VersionInfo) => applied.push({ id, info })
      } as never,
      installer: {} as never,
      resolver: {
        resolve: async () => ({
          installedVersion: 'h1',
          latestVersion: 'h1',
          hasUpdate: false,
          resolvedBy: 'skillFolderHash',
          unknown: false
        })
      } as never,
      gitCache: {} as never,
      officialCatalog: {} as never,
      auditService: {} as never,
      notifications: new NotificationCenter({ emit: () => {} }),
      configStore: fakeConfigStore({
        update: { watchLocalSources: false },
        install: { targetAgents: ['claude-code'], scope: 'global' }
      }),
      onChecked: () => {}
    })

    engine.checkAll()
    // Имитируем завершение асинхронной пересборки реестра после старта checkAll.
    current = newEntry
    resolveIdle()
    await runner.last

    expect(applied).toHaveLength(1)
    expect(applied[0].id).toBe('local1:esmp')
  })
})

// -- helpers --

function mkEntry(over: Partial<CatalogEntry> = {}): CatalogEntry {
  return makeCatalogEntry({
    updateStatus: 'unknown',
    installations: [
      {
        agent: 'claude-code',
        installedVersion: 'v1',
        installPath: '/h/.claude/skills/alpha',
        isSymlink: false
      }
    ],
    ...over
  })
}

function mkSource(type: Source['type'], config: Partial<Source['config']>): Source {
  return makeSource({
    name: 's1',
    type,
    config: { url: null, authMode: null, ...config }
  })
}

function okResult(skillId: string): InstallResult {
  return { skillId, status: 'ok', installedVersion: 'v2', outcomes: [], error: null }
}
