import type { CatalogEntry } from '@shared/domain/skill'
import type { UpdateSettings } from '@shared/domain/config'
import type { UpdateCheckResult, UpdateCheckEntry, UpdateRunSummary } from '@shared/domain/update'
import type { InstallRequest } from '@shared/domain/install'
import type { JobContext } from '../jobs/JobRunner'
import type { JobRunner } from '../jobs/JobRunner'
import type { SourceManager, GitCache } from '../sources'
import type { OfficialCatalog } from '../sources/officialCatalog'
import type { SkillRegistry } from '../registry'
import type { InstallerService } from '../installer'
import type { ConfigStore } from '../config/ConfigStore'
import type { VersionResolver, LockEntry } from '../version'
import { findLockEntry, updateGlobalLockEntries, parseOfficialRef } from '../version'
import type { NotificationCenter } from '../notifications/NotificationCenter'
import type { AuditService } from '../security/AuditService'
import { getSourceDomain } from '@shared/domain/source'
import { logger } from '../logger'
import { mapWithConcurrency } from '../util/pool'
import { resolveConcurrency } from '../util/concurrency'
import { buildResolveContext } from './resolveContext'
import { resolveLocale, mt } from '../i18n'

export interface UpdateEngineDeps {
  jobRunner: JobRunner
  sourceManager: SourceManager
  skillRegistry: SkillRegistry
  installer: InstallerService
  resolver: VersionResolver
  notifications: NotificationCenter
  configStore: ConfigStore
  gitCache: GitCache
  officialCatalog: OfficialCatalog
  auditService: AuditService
  onChecked: (result: UpdateCheckResult) => void
}

// Проверки версий IO-bound (сеть) — можно шире; установки запускают npx/git — уже.
// Оба масштабируются под CPU и переопределяются env-переменными (follow-up [18]).
const CHECK_CONCURRENCY = resolveConcurrency({
  envVar: 'SKILLS_CHECK_CONCURRENCY',
  min: 2,
  max: 8,
  fallback: 6
})
const RUN_CONCURRENCY = resolveConcurrency({
  envVar: 'SKILLS_INSTALL_CONCURRENCY',
  min: 1,
  max: 6,
  fallback: 4
})

/**
 * Проверка и применение обновлений skills. Режимы: вручную / при запуске / по расписанию /
 * при изменении локального источника. Оркеструет Version Resolver + Registry + Installer,
 * генерирует уведомления (FR8).
 */
export class UpdateEngine {
  private intervalTimer: ReturnType<typeof setInterval> | null = null
  private unsubIndexed: (() => void) | null = null

  constructor(private readonly deps: UpdateEngineDeps) {}

  /**
   * Запускает проверку при старте / расписание / реакцию на локальные изменения.
   * Проверка при запуске откладывается до готовности реестра (`ready`), иначе она
   * отработала бы по пустому набору установленных skills, оставив у всех статус «Неизвестно».
   */
  start(ready?: Promise<unknown>): void {
    this.reconfigure()
    this.unsubIndexed = this.deps.sourceManager.onIndexed((r) => {
      if (this.settings().watchLocalSources && r.source.type === 'local') {
        this.checkAll()
      }
    })
    if (this.settings().checkOnLaunch) {
      if (ready) void ready.then(() => this.checkAll())
      else this.checkAll()
    }
  }

  stop(): void {
    if (this.intervalTimer) clearInterval(this.intervalTimer)
    this.intervalTimer = null
    this.unsubIndexed?.()
    this.unsubIndexed = null
  }

  /** Перечитывает расписание из настроек. */
  reconfigure(): void {
    if (this.intervalTimer) clearInterval(this.intervalTimer)
    this.intervalTimer = null
    const s = this.settings()
    if (s.scheduleEnabled && s.scheduleIntervalMinutes && s.scheduleIntervalMinutes > 0) {
      this.intervalTimer = setInterval(() => this.checkAll(), s.scheduleIntervalMinutes * 60_000)
    }
  }

  getSettings(): UpdateSettings {
    return this.settings()
  }

  setSettings(patch: Partial<UpdateSettings>): UpdateSettings {
    const next = { ...this.settings(), ...patch }
    this.deps.configStore.update({ update: next })
    this.reconfigure()
    return next
  }

  /** Проверка обновлений всех установленных skills. Возвращает jobId. */
  checkAll(): string {
    const { jobId } = this.deps.jobRunner.start('update.check', async (ctx) => {
      // Ждём завершения асинхронной пересборки индекса (напр. после onIndexed),
      // иначе checkAll увидит устаревшие/сиротские записи до завершения scan().
      await this.deps.skillRegistry.waitIdle?.()
      const result = await this.checkEntries(this.installedEntries(), ctx)
      this.deps.onChecked(result)

      const autoDomains = this.settings().autoUpdateDomains ?? []
      if (autoDomains.length > 0 && result.updatesAvailable > 0) {
        const updateableIds = new Set(
          result.entries.filter((r) => r.hasUpdate).map((r) => r.skillId)
        )
        const candidates = this.installedEntries().filter((e) => updateableIds.has(e.id))

        const toUpdate: CatalogEntry[] = []
        const skippedOfficial: CatalogEntry[] = []

        for (const entry of candidates) {
          const source = this.deps.sourceManager.get(entry.sourceId)
          const domain = getSourceDomain(source || { type: entry.sourceType, config: {} })
          if (autoDomains.includes(domain)) {
            if (entry.sourceType === 'official') {
              const audit = await this.deps.auditService.get('skills.sh', entry.name)
              if (
                audit.worstRisk === 'medium' ||
                audit.worstRisk === 'high' ||
                audit.worstRisk === 'critical'
              ) {
                skippedOfficial.push(entry)
                continue
              }
            }
            toUpdate.push(entry)
          }
        }

        if (toUpdate.length > 0) {
          this.deps.jobRunner.start('update.run', async (runCtx) => {
            const summary = await this.runEntries(toUpdate, runCtx, true)
            const locale = resolveLocale(this.deps.configStore.get().ui.language)
            let msg = mt(locale, 'jobs.update.autoResult', {
              ok: summary.ok,
              failed: summary.failed
            })
            if (skippedOfficial.length > 0) {
              msg += mt(locale, 'jobs.update.autoSkippedRisk', {
                names: skippedOfficial.map((e) => e.name).join(', ')
              })
            }
            this.deps.notifications.add({
              type: 'update_success',
              title: mt(locale, 'jobs.update.autoCompleted'),
              message: msg
            })
            return summary
          })
        } else if (skippedOfficial.length > 0) {
          const locale = resolveLocale(this.deps.configStore.get().ui.language)
          this.deps.notifications.add({
            type: 'update_available',
            title: mt(locale, 'jobs.update.autoSkipped'),
            message: mt(locale, 'jobs.update.autoSkippedMsg', {
              names: skippedOfficial.map((e) => e.name).join(', ')
            })
          })
        }
      }

      return result
    })
    return jobId
  }

  /** Проверка обновлений одного skill. */
  checkOne(skillId: string): string {
    const { jobId } = this.deps.jobRunner.start('update.check', async (ctx) => {
      const entry = this.deps.skillRegistry.get(skillId)
      const result = await this.checkEntries(entry ? [entry] : [], ctx)
      this.deps.onChecked(result)
      return result
    })
    return jobId
  }

  /** Обновление одного skill (переустановка с force). */
  runOne(skillId: string): string {
    const { jobId } = this.deps.jobRunner.start('update.run', async (ctx) => {
      const entry = this.deps.skillRegistry.get(skillId)
      return entry ? this.runEntries([entry], ctx) : { ok: 0, failed: 0, skipped: 0 }
    })
    return jobId
  }

  /** Обновление всех skills с доступным обновлением. */
  runAll(): string {
    const { jobId } = this.deps.jobRunner.start('update.run', async (ctx) => {
      const targets = this.installedEntries().filter((e) => e.hasUpdate)
      return this.runEntries(targets, ctx)
    })
    return jobId
  }

  // -- внутреннее --

  private settings(): UpdateSettings {
    return this.deps.configStore.get().update
  }

  private installedEntries(): CatalogEntry[] {
    return this.deps.skillRegistry.query({
      text: null,
      sourceIds: null,
      statuses: ['installed'],
      sort: 'name-asc',
      page: 0,
      pageSize: 100_000
    }).items
  }

  private async checkEntries(entries: CatalogEntry[], ctx: JobContext): Promise<UpdateCheckResult> {
    const checkedAt = new Date().toISOString()
    let done = 0

    const raw = await mapWithConcurrency(entries, CHECK_CONCURRENCY, async (entry) => {
      if (ctx.signal.aborted) return null
      const result = await this.checkEntry(entry, checkedAt, ctx)
      done += 1
      const locale = resolveLocale(this.deps.configStore.get().ui.language)
      ctx.progress(
        Math.round((done / Math.max(1, entries.length)) * 100),
        mt(locale, 'jobs.update.checkedCount', { count: done })
      )
      return result
    })

    const results = raw.filter((r): r is UpdateCheckEntry => r !== null)
    const updatesAvailable = results.filter((r) => r.hasUpdate).length
    return { checkedAt, updatesAvailable, entries: results }
  }

  private async checkEntry(
    entry: CatalogEntry,
    checkedAt: string,
    ctx: JobContext
  ): Promise<UpdateCheckEntry | null> {
    const source = this.deps.sourceManager.get(entry.sourceId)
    const lockEntry = await findLockEntry(entry.name)
    // Для git-источника — фетчим свежие коммиты перед проверкой (follow-up).
    // Если фетч падает (сеть/доступы), пропускаем проверку (обновление не подтверждено).
    let gitLocalDir: string | null = null
    if (source?.type === 'git') {
      try {
        gitLocalDir = await this.deps.gitCache.ensure(source, ctx)
      } catch (err) {
        logger.warn(
          `Проверка обновления пропущена: не удалось обновить источник для ${entry.name}`,
          err
        )
        return null
      }
    }
    const info = await this.deps.resolver.resolve(
      buildResolveContext(entry, source, lockEntry, gitLocalDir)
    )
    this.deps.skillRegistry.applyVersion(entry.id, info, checkedAt)

    // Свап official→local (Q8-02): если версию official-записи определить не удалось,
    // а skills.sh определённо не подтверждает наличие репозитория — понижаем в local.
    if (info.unknown && entry.sourceType === 'official') {
      await this.maybeDemoteOfficial(entry)
    }

    if (info.hasUpdate) {
      const locale = resolveLocale(this.deps.configStore.get().ui.language)
      this.deps.notifications.add(
        {
          type: 'update_available',
          title: mt(locale, 'jobs.update.newVersionTitle'),
          message: `${entry.name}: ${info.installedVersion ?? '—'} → ${info.latestVersion ?? '—'}`,
          skillId: entry.id,
          sourceId: entry.sourceId
        },
        info.latestVersion ?? undefined
      )
    }

    return {
      skillId: entry.id,
      installedVersion: info.installedVersion,
      latestVersion: info.latestVersion,
      hasUpdate: info.hasUpdate,
      resolvedBy: info.resolvedBy
    }
  }

  /** Понижает official-запись в local, если skills.sh определённо не знает её репозиторий. */
  private async maybeDemoteOfficial(entry: CatalogEntry): Promise<void> {
    const ownerRepo = parseOfficialRef(entry.sourceRef)?.ownerRepo
    if (!ownerRepo) return
    const published = await this.deps.officialCatalog.repoPublished(ownerRepo, entry.name)
    if (published === false) {
      logger.info(`Свап official→local: ${entry.name} не найден в skills.sh`)
      this.deps.skillRegistry.demoteToLocal(entry.id)
    }
  }

  private async runEntries(
    entries: CatalogEntry[],
    ctx: JobContext,
    silent = false
  ): Promise<UpdateRunSummary> {
    const config = this.deps.configStore.get().install
    let done = 0

    const outcomes = await mapWithConcurrency(entries, RUN_CONCURRENCY, async (entry) => {
      const agents = entry.installations.map((i) => i.agent)
      const request: InstallRequest = {
        skillId: entry.id,
        sourceId: entry.sourceId,
        sourceRef: entry.sourceRef,
        targetAgents: agents.length > 0 ? agents : config.targetAgents,
        scope: config.scope,
        force: true
      }
      const result = await this.deps.installer.startInstall(request).promise
      done += 1
      const locale = resolveLocale(this.deps.configStore.get().ui.language)
      ctx.progress(
        Math.round((done / Math.max(1, entries.length)) * 100),
        mt(locale, 'jobs.update.runProgress', { done, total: entries.length })
      )

      if (!result || result.status === 'failed') {
        if (!silent) {
          this.deps.notifications.add({
            type: 'update_error',
            title: mt(locale, 'jobs.update.errorTitle'),
            message: mt(locale, 'jobs.update.errorMsg', { name: entry.name }),
            skillId: entry.id
          })
        }
        return 'failed' as const
      }
      if (result.status === 'skipped') return 'skipped' as const
      if (!silent) {
        this.deps.notifications.add({
          type: 'update_success',
          title: mt(locale, 'jobs.update.successTitle'),
          message: mt(locale, 'jobs.update.successMsg', { name: entry.name }),
          skillId: entry.id
        })
      }
      return 'ok' as const
    })

    const summary: UpdateRunSummary = { ok: 0, failed: 0, skipped: 0 }
    for (const outcome of outcomes) summary[outcome] += 1

    // Переопределяем версии обновлённых skills, иначе в списке/карточке остаётся статус
    // «Есть обновление» (rescan сохраняет прежние поля версий). Берём свежие записи из реестра.
    const updatedIds = entries.filter((_, i) => outcomes[i] === 'ok').map((e) => e.id)

    // Обновляем global lock entry новыми версиями, если они определены через стратегии.
    // Поля атрибуции (source/sourceType/skillPath) не переписываем: раньше сюда попадали
    // внутренние id приложения (uuid источника, `installed`) и `sourceType: local`, из-за чего
    // skill терял связь с репозиторием и навсегда становился «локальным» в каталоге.
    const patches: Record<string, Partial<LockEntry>> = {}
    for (const [i, entry] of entries.entries()) {
      if (outcomes[i] === 'ok' && entry.latestVersion) {
        const patch: Partial<LockEntry> = {}
        if (entry.resolvedBy === 'skillFolderHash') {
          patch.skillFolderHash = entry.latestVersion
        } else if (entry.resolvedBy === 'gitCommitSha' || entry.resolvedBy === 'gitTag') {
          patch.ref = entry.latestVersion
        }
        // Стратегия без записываемого в lock поля (напр. changelog) даёт пустой патч —
        // не отправляем его, иначе запись обновляется одним `updatedAt` без смысла.
        if (Object.keys(patch).length > 0) patches[entry.name] = patch
      }
    }
    await updateGlobalLockEntries(patches)

    const fresh = updatedIds
      .map((id) => this.deps.skillRegistry.get(id))
      .filter((e): e is CatalogEntry => e !== null)
    if (fresh.length > 0) await this.checkEntries(fresh, ctx)

    logger.info('Обновление завершено', summary)
    return summary
  }
}
