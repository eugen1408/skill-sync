import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Source, RawSkill } from '@shared/domain/source'
import { OFFICIAL_SOURCE_ID, ORPHAN_SOURCE_ID } from '@shared/domain/source'
import type { CatalogEntry, AgentInstallation, VersionInfo } from '@shared/domain/skill'
import { normalizeSkillKey, catalogEntryId } from '@shared/domain/skill'
import type { OfficialSkill } from '../sources/officialCatalog'
import { parseFrontmatter, SKILL_MANIFEST_NAMES } from '../sources/skillDiscovery'
import type { CatalogQuery, CatalogPage } from '@shared/ipc/contract'
import type { SourceManager, GitCache } from '../sources'
import { logger } from '../logger'
import { RegistryStore } from './store'
import { queryCatalog } from './query'
import { scanInstalledSkills } from './installedScanner'
import type { SkillAttribution } from './lockAttribution'
import { pickInstalledOwner } from './ownerResolution'

type InstalledMap = Map<string, AgentInstallation[]>
type InstalledScanner = () => Promise<InstalledMap>

/**
 * Локальный индекс каталога: слияние skills источников (Часть 2), установленных на диске
 * и версий (Часть 3/6). Быстрые поиск/фильтрация без сетевых вызовов; версии освежает
 * Update Engine (Часть 6) через applyVersion.
 */
export class SkillRegistry {
  private entries = new Map<string, CatalogEntry>()
  private installed: InstalledMap = new Map()
  private unsub: (() => void) | null = null
  /** Карта атрибуции установленных skills к источникам из `.skill-lock.json` (Часть 8). */
  private attribution = new Map<string, SkillAttribution>()
  /** Slug'и, принудительно понижённые в local (свап official→local при ошибке, Часть 8). */
  private demoted = new Set<string>()
  /** Источник-владелец, выбранный при явной установке/обновлении (slug → sourceId). */
  private owners = new Map<string, string>()
  /**
   * Записи последнего живого поиска официального каталога (не индексируются в `entries`).
   * Нужны, чтобы `get(id)` мог отдать карточку по клику в результат поиска.
   */
  private liveOfficial = new Map<string, CatalogEntry>()
  /** Сериализация асинхронных пересборок индекса, чтобы rebuild и onSourceIndexed не перемешивались. */
  private opChain: Promise<void> = Promise.resolve()

  constructor(
    private readonly store: RegistryStore,
    private readonly sourceManager: SourceManager,
    private readonly emit: () => void,
    private readonly scan: InstalledScanner = scanInstalledSkills,
    private readonly gitCache?: Pick<GitCache, 'existingDir'>
  ) {}

  /** Устанавливает карту атрибуции из lock (Часть 8); применяется при следующей пересборке. */
  setLockAttribution(attribution: Map<string, SkillAttribution>): void {
    this.attribution = attribution
  }

  /** Запоминает источник, из которого skill был установлен/обновлён (для разрешения дублей). */
  recordInstalledSource(skillName: string, sourceId: string): void {
    const slug = normalizeSkillKey(skillName)
    if (!slug) return
    this.owners.set(slug, sourceId)
  }

  /** Сбрасывает сохранённого владельца при удалении skill. */
  clearInstalledSource(skillName: string): void {
    const slug = normalizeSkillKey(skillName)
    if (slug) this.owners.delete(slug)
  }

  async init(): Promise<void> {
    for (const s of this.store.loadDemoted()) this.demoted.add(s)
    for (const [slug, sourceId] of Object.entries(this.store.loadOwners())) {
      this.owners.set(slug, sourceId)
    }
    for (const entry of this.store.load()) this.entries.set(entry.id, entry)
    this.unsub = this.sourceManager.onIndexed((r) => {
      void this.onSourceIndexed(r.source, r.skills).catch((err) =>
        logger.error('Ошибка обновления индекса после индексации источника', err)
      )
    })
    await this.rebuild()
  }

  dispose(): void {
    this.unsub?.()
    this.unsub = null
  }

  /** Ждёт завершения текущей пересборки/индексации индекса (для координации с UpdateEngine). */
  waitIdle(): Promise<void> {
    return this.opChain
  }

  query(query: CatalogQuery): CatalogPage {
    return queryCatalog(this.visibleEntries(), query)
  }

  /** Как query, но с добавлением внешних записей (живой официальный каталог). */
  queryWith(query: CatalogQuery, extra: CatalogEntry[]): CatalogPage {
    return queryCatalog([...this.visibleEntries(), ...extra], query)
  }

  /** Видимые записи локального индекса (git/local + установленные), без пагинации. */
  visibleEntries(): CatalogEntry[] {
    const enabled = new Set(
      this.sourceManager
        .list()
        .filter((s) => s.enabled)
        .map((s) => s.id)
    )
    return [...this.entries.values()].filter((e) => {
      if (e.sourceId !== ORPHAN_SOURCE_ID && !enabled.has(e.sourceId)) return false
      if (e.installed) return true
      const source = this.sourceManager.get(e.sourceId)
      if (source?.config?.hiddenSkills?.includes(e.name)) return false
      return true
    })
  }

  /**
   * Строит записи каталога из живого поиска официального источника (не индексируется).
   * Пропускает skills, уже присутствующие в локальном индексе (установленные/из других
   * источников) — они показываются своей записью. Применяет статус установки.
   */
  buildOfficialEntries(skills: OfficialSkill[]): CatalogEntry[] {
    const existing = new Set([...this.entries.values()].map((e) => normalizeSkillKey(e.name)))
    const seen = new Set<string>()
    const officialSource = this.sourceManager.get(OFFICIAL_SOURCE_ID)
    const hidden = new Set(officialSource?.config?.hiddenSkills ?? [])

    const out: CatalogEntry[] = []
    for (const s of skills) {
      const key = normalizeSkillKey(s.name)
      if (!key || existing.has(key) || seen.has(key)) continue
      seen.add(key)
      const installations = this.installed.get(key) ?? []
      const installed = installations.length > 0
      if (!installed && hidden.has(s.name)) continue
      out.push({
        id: catalogEntryId(OFFICIAL_SOURCE_ID, s.name),
        name: s.name,
        description: null,
        sourceId: OFFICIAL_SOURCE_ID,
        sourceType: 'official',
        installed,
        installations,
        latestVersion: null,
        hasUpdate: false,
        resolvedBy: null,
        lastCheckedAt: null,
        updateStatus: installed ? 'unknown' : 'not_installed',
        sourceRef: s.sourceRef,
        installs: s.installs
      })
    }
    // Кэшируем результаты последнего поиска, чтобы клик по карточке (get/audit) их нашёл.
    this.liveOfficial = new Map(out.map((e) => [e.id, e]))
    return out
  }

  get(id: string): CatalogEntry | null {
    return this.entries.get(id) ?? this.liveOfficial.get(id) ?? null
  }

  async refreshIndex(): Promise<void> {
    await this.rebuild()
  }

  /** Записывает результат определения версии (вызывает Update Engine, Часть 6). */
  applyVersion(skillId: string, info: VersionInfo, checkedAt: string): void {
    const entry = this.entries.get(skillId)
    if (!entry) return
    // Version Resolver определяет и installed-версию (по выигравшей стратегии) — переносим её
    // в установки, иначе «Установленная версия» осталась бы только из lock (или пустой).
    const installations =
      info.installedVersion != null
        ? entry.installations.map((i) => ({ ...i, installedVersion: info.installedVersion }))
        : entry.installations
    this.entries.set(skillId, {
      ...entry,
      installations,
      latestVersion: info.latestVersion,
      hasUpdate: info.hasUpdate,
      resolvedBy: info.resolvedBy,
      lastCheckedAt: checkedAt,
      updateStatus: !entry.installed
        ? 'not_installed'
        : info.unknown
          ? 'unknown'
          : info.hasUpdate
            ? 'update_available'
            : 'up_to_date'
    })
    this.persist()
  }

  /** Пересканирует установленные и пересобирает индекс (включая атрибуцию из lock). */
  async rescanInstalled(): Promise<void> {
    await this.rebuild()
  }

  /**
   * Свап official→local при ошибке (Q8-02): помечает skill принудительно локальным
   * и пересобирает его запись как локальную осиротевшую. Вызывается Update Engine,
   * когда для official-записи skills.sh определённо не подтверждает наличие.
   */
  demoteToLocal(skillId: string): void {
    const entry = this.entries.get(skillId)
    if (!entry || entry.sourceId !== OFFICIAL_SOURCE_ID) return
    const slug = normalizeSkillKey(entry.name)
    this.demoted.add(slug)
    // Снимок до удаления — чтобы локальная запись унаследовала версии из official.
    const prev = new Map(this.entries)
    this.entries.delete(skillId)
    const local = this.buildInstalledEntry(slug, entry.installations, prev)
    this.entries.set(local.id, local)
    this.persist()
  }

  // -- внутреннее --

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.opChain.then(fn, fn)
    this.opChain = run.catch(() => {})
    return run
  }

  private rebuild(): Promise<void> {
    return this.enqueue(async () => {
      // Снимок прежних записей: из него берём поля версий, т.к. this.entries пересобирается
      // с нуля (иначе после rescan все записи потеряли бы статус и стали «Неизвестно»).
      const prev = this.entries
      this.installed = await this.scan()
      const next = new Map<string, CatalogEntry>()
      for (const source of this.sourceManager.list()) {
        // Официальный источник не индексируется — он живой (см. OfficialCatalog).
        if (source.type === 'official') continue

        if (!this.sourceManager.hasIndexed(source.id)) {
          // Источник ещё не проиндексирован в этом запуске.
          // Сохраняем его старые карточки из кэша (prev), чтобы они не превратились в local.
          for (const oldEntry of prev.values()) {
            if (oldEntry.sourceId === source.id) {
              const slug = normalizeSkillKey(oldEntry.name)
              const installations = this.installed.get(slug) ?? []
              const entry: CatalogEntry = {
                ...oldEntry,
                installations,
                installed: installations.length > 0
              }
              next.set(entry.id, entry)
            }
          }
          continue
        }

        for (const raw of this.sourceManager.listSkills(source.id)) {
          const entry = this.buildEntry(source, raw, prev)
          next.set(entry.id, entry)
        }
      }
      this.entries = next
      await this.reconcileDuplicateOwners(prev)
      this.attributeInstalled(prev)
      await this.hydrateInstalledDescriptions()
      this.persist()
    })
  }

  private onSourceIndexed(source: Source, skills: RawSkill[]): Promise<void> {
    if (source.type === 'official') return Promise.resolve() // официальный источник живой, не индексируется
    return this.enqueue(async () => {
      this.installed = await this.scan()
      // Снимок до мутаций — источник версий для пересобираемых записей (иначе статус теряется).
      const prev = new Map(this.entries)
      for (const [id, entry] of this.entries) {
        if (entry.sourceId === source.id) this.entries.delete(id)
      }
      for (const raw of skills) {
        const entry = this.buildEntry(source, raw, prev)
        this.entries.set(entry.id, entry)
      }
      await this.reconcileDuplicateOwners(prev)
      this.attributeInstalled(prev)
      await this.hydrateInstalledDescriptions()
      this.persist()
    })
  }

  private buildEntry(
    source: Source,
    raw: RawSkill,
    prevEntries: Map<string, CatalogEntry>
  ): CatalogEntry {
    const id = catalogEntryId(source.id, raw.name)
    let prev = prevEntries.get(id)
    const slug = normalizeSkillKey(raw.name)
    const installations = this.installed.get(slug) ?? []
    const installed = installations.length > 0

    if (!prev && installed) {
      for (const e of prevEntries.values()) {
        if (e.sourceId === ORPHAN_SOURCE_ID && normalizeSkillKey(e.name) === slug && e.installed) {
          prev = e
          break
        }
      }
    }

    return {
      id,
      name: raw.name,
      description: raw.description,
      sourceId: source.id,
      sourceType: source.type,
      installed,
      installations,
      latestVersion: prev?.latestVersion ?? null,
      hasUpdate: prev?.hasUpdate ?? false,
      resolvedBy: prev?.resolvedBy ?? null,
      lastCheckedAt: prev?.lastCheckedAt ?? null,
      updateStatus: !installed
        ? 'not_installed'
        : prev?.updateStatus === 'not_installed'
          ? source.type === 'official'
            ? 'unknown'
            : 'up_to_date'
          : (prev?.updateStatus ?? 'unknown'),
      sourceRef: raw.sourceRef,
      installs: prev?.installs ?? null,
      installedInSource: null
    }
  }

  /**
   * Когда один и тот же установленный skill есть сразу в нескольких включённых источниках,
   * оставляет `installed: true` только у реального источника-владельца (по симлинку, истории
   * установок, совпадению содержимого или `.skill-lock.json`), а остальным дублям ставит
   * `installed: false` и ссылку `installedInSource`, чтобы не было путаницы и случайной
   * перезаписи при «Обновить все».
   */
  private async reconcileDuplicateOwners(prevEntries: Map<string, CatalogEntry>): Promise<void> {
    const enabledSources = new Map(
      this.sourceManager
        .list()
        .filter((s) => s.enabled)
        .map((s) => [s.id, s])
    )

    const bySlug = new Map<string, CatalogEntry[]>()
    for (const entry of this.entries.values()) {
      if (entry.sourceId === ORPHAN_SOURCE_ID || entry.sourceId === OFFICIAL_SOURCE_ID) continue
      if (!enabledSources.has(entry.sourceId)) continue
      const slug = normalizeSkillKey(entry.name)
      if (!slug) continue
      const list = bySlug.get(slug)
      if (list) list.push(entry)
      else bySlug.set(slug, [entry])
    }

    for (const [slug, group] of bySlug) {
      const installations = this.installed.get(slug)
      if (!installations || installations.length === 0) {
        for (const entry of group) {
          if (entry.installedInSource) {
            this.entries.set(entry.id, { ...entry, installedInSource: null })
          }
        }
        continue
      }

      if (group.length === 1) {
        const only = group[0]
        if (only.installedInSource) {
          this.entries.set(only.id, { ...only, installedInSource: null })
        }
        continue
      }

      const candidates = group.map((entry) => ({
        source: enabledSources.get(entry.sourceId)!,
        sourceRef: entry.sourceRef
      }))
      const ownerId = await pickInstalledOwner(
        installations,
        candidates,
        this.owners.get(slug),
        this.attribution.get(slug),
        this.gitCache
      )
      const ownerName = enabledSources.get(ownerId)?.name ?? ownerId

      for (const entry of group) {
        if (entry.sourceId === ownerId) {
          const prev = prevEntries.get(entry.id)
          const wasNonOwner = !entry.installed || entry.updateStatus === 'not_installed'
          this.entries.set(entry.id, {
            ...entry,
            installed: true,
            installations,
            installedInSource: null,
            updateStatus: wasNonOwner
              ? prev?.installed && prev.updateStatus !== 'not_installed'
                ? prev.updateStatus
                : 'unknown'
              : entry.updateStatus
          })
        } else {
          this.entries.set(entry.id, {
            ...entry,
            installed: false,
            installations: [],
            latestVersion: null,
            hasUpdate: false,
            resolvedBy: null,
            updateStatus: 'not_installed',
            installedInSource: ownerName
          })
        }
      }
    }
  }

  /**
   * Атрибутирует установленные skills, не покрытые индексированными источниками (Часть 8):
   * по карте из lock — к git/official-источнику; иначе (нет lock-записи) — локальный осиротевший.
   * Пересобирает синтетические бакеты `installed`/`official` целиком, сохраняя поля версий.
   */
  private attributeInstalled(prevEntries: Map<string, CatalogEntry>): void {
    const covered = new Set(
      [...this.entries.values()]
        .filter((e) => e.sourceId !== ORPHAN_SOURCE_ID && e.sourceId !== OFFICIAL_SOURCE_ID)
        .map((e) => normalizeSkillKey(e.name))
    )
    const rebuilt: CatalogEntry[] = []
    for (const [slug, installations] of this.installed) {
      if (covered.has(slug)) continue
      rebuilt.push(this.buildInstalledEntry(slug, installations, prevEntries))
      covered.add(slug)
    }
    for (const [id, entry] of this.entries) {
      if (entry.sourceId === ORPHAN_SOURCE_ID || entry.sourceId === OFFICIAL_SOURCE_ID) {
        this.entries.delete(id)
      }
    }
    for (const entry of rebuilt) this.entries.set(entry.id, entry)
  }

  /** Строит запись установленного skill по атрибуции из lock (git/official) или как локальную. */
  private buildInstalledEntry(
    slug: string,
    installations: AgentInstallation[],
    prevEntries: Map<string, CatalogEntry>
  ): CatalogEntry {
    const name = basename(installations[0]?.installPath ?? slug)
    const attr = this.demoted.has(slug) ? undefined : this.attribution.get(slug)

    if (attr?.sourceKind === 'official') {
      return this.installedEntry(
        catalogEntryId(OFFICIAL_SOURCE_ID, name),
        name,
        OFFICIAL_SOURCE_ID,
        'official',
        attr.sourceRef,
        installations,
        prevEntries
      )
    }
    if (attr?.sourceKind === 'git' && attr.sourceUrl) {
      const source = this.sourceManager
        .list()
        .find((s) => s.type === 'git' && s.config.url === attr.sourceUrl)
      if (source) {
        return this.installedEntry(
          catalogEntryId(source.id, name),
          name,
          source.id,
          'git',
          attr.sourceRef,
          installations,
          prevEntries
        )
      }
    }
    // Нет lock-записи (или git-источник ещё не подключён) → локальный осиротевший.
    return this.installedEntry(
      `${ORPHAN_SOURCE_ID}:${slug}`,
      name,
      ORPHAN_SOURCE_ID,
      'local',
      name,
      installations,
      prevEntries
    )
  }

  /** Общая сборка записи установленного skill с сохранением полей версий из предыдущей. */
  private installedEntry(
    id: string,
    name: string,
    sourceId: string,
    sourceType: CatalogEntry['sourceType'],
    sourceRef: string,
    installations: AgentInstallation[],
    prevEntries: Map<string, CatalogEntry>
  ): CatalogEntry {
    let prev = prevEntries.get(id)
    if (!prev) {
      const slug = normalizeSkillKey(name)
      for (const e of prevEntries.values()) {
        if (normalizeSkillKey(e.name) === slug && e.installed) {
          prev = e
          break
        }
      }
    }

    return {
      id,
      name,
      description: prev?.description ?? null,
      sourceId,
      sourceType,
      installed: true,
      installations,
      latestVersion: prev?.latestVersion ?? null,
      hasUpdate: prev?.hasUpdate ?? false,
      resolvedBy: prev?.resolvedBy ?? null,
      lastCheckedAt: prev?.lastCheckedAt ?? null,
      updateStatus:
        prev?.updateStatus === 'not_installed'
          ? sourceType === 'official'
            ? 'unknown'
            : 'up_to_date'
          : (prev?.updateStatus ?? 'unknown'),
      sourceRef,
      installs: prev?.installs ?? null
    }
  }

  /** Подтягивает description из локального SKILL.md для установленных карточек без описания. */
  private async hydrateInstalledDescriptions(): Promise<void> {
    const targets = [...this.entries.values()].filter(
      (e) => e.installed && !e.description && e.installations[0]?.installPath
    )
    if (targets.length === 0) return

    const cache = new Map<string, Promise<string | null>>()
    const readDesc = (installPath: string): Promise<string | null> => {
      const existing = cache.get(installPath)
      if (existing) return existing
      const p = (async () => {
        for (const name of SKILL_MANIFEST_NAMES) {
          const content = await readFile(join(installPath, name), 'utf8').catch(() => null)
          if (content) return parseFrontmatter(content).description
        }
        return null
      })()
      cache.set(installPath, p)
      return p
    }

    await Promise.all(
      targets.map(async (entry) => {
        const desc = await readDesc(entry.installations[0].installPath)
        if (!desc) return
        // Перечитываем актуальную запись после await: applyVersion или пересборка могли её обновить/удалить.
        const current = this.entries.get(entry.id)
        if (current && !current.description) {
          this.entries.set(entry.id, { ...current, description: desc })
        }
      })
    )
  }

  private persist(): void {
    this.store.save([...this.entries.values()], [...this.demoted], Object.fromEntries(this.owners))
    this.emit()
  }
}
