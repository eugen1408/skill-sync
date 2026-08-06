import { app, ipcMain, dialog, shell, BrowserWindow, type OpenDialogOptions } from 'electron'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import * as path from 'node:path'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { findLockEntry, parseOfficialRef } from '../version'
import { mt, resolveLocale } from '../i18n'
import type { Locale } from '@shared/i18n/messages'
import {
  resolveSourceSkillDir,
  canonicalSkillPath,
  pathContextFromSettings
} from '../installer/paths'
import { gitRepoWebUrl } from '@shared/domain/gitSource'
import { IpcInvoke } from '@shared/ipc/channels'
import type { ConfigPatch, CatalogQuery } from '@shared/ipc/contract'
import type { AddSourceInput } from '@shared/domain/source'
import type { InstallRequest, ReconcileAgentsRequest } from '@shared/domain/install'
import type { UpdateSettings } from '@shared/domain/config'
import { KNOWN_AGENTS } from '@shared/domain/agent'
import type { AuditService } from '../security/AuditService'
import type { OfficialCatalog } from '../sources/officialCatalog'
import type { ConfigStore } from '../config/ConfigStore'
import type { JobRunner } from '../jobs/JobRunner'
import type { AppUpdater } from '../appUpdater'
import type { SourceManager } from '../sources'
import type { GitCache } from '../sources/gitCache'
import { getSkillReadme } from '../catalog/readmeService'
import type { SkillRegistry } from '../registry'
import type { InstallerService } from '../installer'
import type { UpdateEngine } from '../update'
import type { NotificationCenter } from '../notifications/NotificationCenter'
import { SecretStore, GITHUB_TOKEN_KEY, applyGithubTokenEnv } from '../secrets/SecretStore'
import { applyProxy } from '../net/proxy'

export interface IpcDeps {
  configStore: ConfigStore
  jobRunner: JobRunner
  appUpdater: AppUpdater
  sourceManager: SourceManager
  skillRegistry: SkillRegistry
  installerService: InstallerService
  updateEngine: UpdateEngine
  notifications: NotificationCenter
  secretStore: SecretStore
  auditService: AuditService
  officialCatalog: OfficialCatalog
  gitCache: GitCache
  /** Базовый URL официального каталога (для ссылок на карточки skills.sh). */
  officialBaseUrl: () => string
  /** Вызывается при изменении секции ui конфига (напр. язык) — для перестройки трея. */
  onUiChanged?: () => void
}

/**
 * Регистрирует базовые IPC-обработчики (app / config / jobs).
 * Доменные обработчики (source:*, catalog:*, install:*, update:*, notifications:*)
 * регистрируются здесь же по мере реализации Частей 2–6.
 */
export function registerIpc(deps: IpcDeps): void {
  const {
    configStore,
    jobRunner,
    appUpdater,
    sourceManager,
    skillRegistry,
    installerService,
    updateEngine,
    notifications,
    secretStore,
    auditService,
    officialCatalog,
    gitCache,
    officialBaseUrl,
    onUiChanged
  } = deps

  /** Язык интерфейса из настроек — для текстов, которые рисует main (диалоги ОС). */
  const locale = (): Locale => resolveLocale(configStore.get().ui.language)

  ipcMain.handle(IpcInvoke.app.getVersion, () => app.getVersion())
  ipcMain.handle(IpcInvoke.app.checkForUpdates, () => appUpdater.checkForUpdates())
  ipcMain.on(IpcInvoke.app.quitAndInstall, () => appUpdater.quitAndInstall())
  ipcMain.handle(IpcInvoke.app.reset, () => {
    const userData = app.getPath('userData')
    const files = ['config.json', 'secrets.bin', 'registry.json']
    const dirs = ['git-cache']
    for (const file of files) {
      try {
        rmSync(join(userData, file), { force: true })
      } catch (e) {
        // ignore
      }
    }
    for (const dir of dirs) {
      try {
        rmSync(join(userData, dir), { recursive: true, force: true })
      } catch (e) {
        // ignore
      }
    }
    app.relaunch()
    app.quit()
  })

  ipcMain.handle(IpcInvoke.config.get, () => configStore.get())
  ipcMain.handle(IpcInvoke.config.update, (_e, patch: ConfigPatch) => {
    const next = configStore.update(patch)
    // Настройка прокси применяется процессно (fetch + дочерние процессы).
    if (patch.network) applyProxy(next.network.proxyUrl)
    // Смена языка (ui) — перестраиваем меню трея на новую локаль.
    if (patch.ui) onUiChanged?.()
    return next
  })

  ipcMain.handle(IpcInvoke.jobs.cancel, (_e, jobId: string) => jobRunner.cancel(jobId))

  ipcMain.handle(IpcInvoke.dialog.selectDirectory, async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
    const opts: OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
  })

  ipcMain.handle(
    IpcInvoke.dialog.confirm,
    async (_e, opts: { message: string; detail?: string; confirmLabel?: string }) => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
      const boxOpts = {
        type: 'warning' as const,
        buttons: [
          mt(locale(), 'common.cancel'),
          opts.confirmLabel ?? mt(locale(), 'common.continue')
        ],
        defaultId: 0,
        cancelId: 0,
        message: opts.message,
        detail: opts.detail
      }
      const { response } = win
        ? await dialog.showMessageBox(win, boxOpts)
        : await dialog.showMessageBox(boxOpts)
      return response === 1
    }
  )

  ipcMain.handle(IpcInvoke.source.list, () => sourceManager.list())
  ipcMain.handle(IpcInvoke.source.add, (_e, input: AddSourceInput) => sourceManager.add(input))
  ipcMain.handle(IpcInvoke.source.remove, async (_e, id: string) => {
    sourceManager.remove(id)
    await skillRegistry.refreshIndex()
  })
  ipcMain.handle(IpcInvoke.source.setEnabled, (_e, id: string, enabled: boolean) =>
    sourceManager.setEnabled(id, enabled)
  )
  ipcMain.handle(IpcInvoke.source.refresh, (_e, id: string) => sourceManager.refresh(id))
  ipcMain.handle(IpcInvoke.source.listSkills, (_e, id: string) => sourceManager.listSkills(id))
  ipcMain.handle(IpcInvoke.source.hideSkill, async (_e, id: string, skillName: string) => {
    sourceManager.hideSkill(id, skillName)
    await skillRegistry.refreshIndex()
  })
  ipcMain.handle(IpcInvoke.source.restoreHiddenSkills, async (_e, id: string) => {
    sourceManager.restoreHiddenSkills(id)
    await skillRegistry.refreshIndex()
  })

  ipcMain.handle(IpcInvoke.catalog.query, async (_e, query: CatalogQuery) => {
    // Официальный каталог — живой: при поиске (≥2 символов) подмешиваем результаты API.
    const officialEnabled = sourceManager.list().some((s) => s.type === 'official' && s.enabled)
    const text = query.text?.trim() ?? ''
    if (!officialEnabled || text.length < 2) return skillRegistry.query(query)
    const skills = await officialCatalog.search(text)
    return skillRegistry.queryWith(query, skillRegistry.buildOfficialEntries(skills))
  })
  ipcMain.handle(IpcInvoke.catalog.get, (_e, id: string) => skillRegistry.get(id))
  ipcMain.handle(IpcInvoke.catalog.refreshIndex, async () => {
    sourceManager.refreshAllNonOfficial()
    await skillRegistry.refreshIndex()
  })
  ipcMain.handle(IpcInvoke.catalog.audit, (_e, skillId: string) => {
    const entry = skillRegistry.get(skillId)
    if (!entry || entry.sourceType !== 'official') return null
    const ref = parseOfficialRef(entry.sourceRef)
    return ref ? auditService.get(ref.ownerRepo, ref.slug) : null
  })
  ipcMain.handle(IpcInvoke.catalog.officialUrl, (_e, skillId: string) => {
    const entry = skillRegistry.get(skillId)
    if (!entry) return null
    // Ссылка доступна для любого skill, чей ref разбирается как owner/repo@slug
    // (official + git-скилы, опубликованные на skills.sh), а не только official.
    const ref = parseOfficialRef(entry.sourceRef)
    if (!ref) return null
    // Карточка skill на skills.sh: {base}/{owner/repo}/{slug}.
    const base = officialBaseUrl().replace(/\/$/, '')
    const path = `${ref.ownerRepo}/${ref.slug}`
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/')
    return `${base}/${path}`
  })
  ipcMain.handle(IpcInvoke.catalog.readme, (_e, skillId: string) => {
    const entry = skillRegistry.get(skillId)
    if (!entry) return null
    return getSkillReadme(entry, sourceManager.get(entry.sourceId), gitCache)
  })
  ipcMain.handle(IpcInvoke.catalog.canonicalPath, (_e, skillId: string) => {
    const entry = skillRegistry.get(skillId)
    if (!entry || !entry.installed) return null
    // Общий каталог установки — тот же расчёт, что у установщика (с учётом scope/installDir).
    return canonicalSkillPath(pathContextFromSettings(configStore.get().install), entry.name)
  })
  ipcMain.handle(IpcInvoke.catalog.repoUrl, async (_e, skillId: string) => {
    const entry = skillRegistry.get(skillId)
    if (!entry) return null
    const source = sourceManager.get(entry.sourceId)
    let url = source?.type === 'git' ? source.config.url : null
    if (!url) url = (await findLockEntry(entry.name))?.sourceUrl ?? null
    return url ? gitRepoWebUrl(url) : null
  })
  ipcMain.handle(IpcInvoke.catalog.sourcePath, (_e, skillId: string) => {
    // Папка skill в локальном источнике: {localPath}/{sourceRef}. Аналог «Открыть репозиторий»
    // для локальных источников — открывает исходники, а не установленную копию.
    const entry = skillRegistry.get(skillId)
    if (!entry) return null
    const source = sourceManager.get(entry.sourceId)
    if (source?.type !== 'local' || !source.config.localPath) return null
    return resolveSourceSkillDir(source.config.localPath, entry.sourceRef)
  })

  ipcMain.handle(IpcInvoke.shell.openExternal, (_e, url: string) => {
    // Открываем только http/https — защита от file://, javascript: и прочих схем.
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
  })
  ipcMain.handle(IpcInvoke.shell.openPath, (_e, path: string) => {
    if (typeof path === 'string' && path) void shell.openPath(path)
  })
  ipcMain.handle(IpcInvoke.shell.openInEditor, (_e, path: string) => {
    // VS Code открывает локальный путь по схеме vscode://file/<abs-path>.
    if (typeof path === 'string' && path) void shell.openExternal(`vscode://file${path}`)
  })

  ipcMain.handle(IpcInvoke.install.run, (_e, request: InstallRequest) =>
    installerService.run(request)
  )
  ipcMain.handle(IpcInvoke.install.uninstall, (_e, skillId: string) =>
    installerService.uninstall(skillId)
  )
  ipcMain.handle(IpcInvoke.install.reconcileAgents, async (_e, request: ReconcileAgentsRequest) => {
    return installerService.reconcile(request)
  })
  ipcMain.handle(
    IpcInvoke.install.previewReconcile,
    async (_e, request: ReconcileAgentsRequest) => {
      return installerService.previewReconcile(request)
    }
  )
  ipcMain.handle(IpcInvoke.install.previewInstall, async (_e, request: InstallRequest) => {
    return installerService.previewInstall(request)
  })
  ipcMain.handle(IpcInvoke.install.checkCli, async () => {
    return installerService.checkCli()
  })
  ipcMain.handle(IpcInvoke.install.getInstalledAgents, async () => {
    const installed: string[] = []
    const home = os.homedir()
    for (const agent of KNOWN_AGENTS) {
      if (!agent.globalDir) continue
      try {
        const agentConfigDir = path.join(home, path.dirname(agent.globalDir))
        if (fs.existsSync(agentConfigDir)) {
          installed.push(agent.id)
        }
      } catch (err) {
        // ignore
      }
    }
    return installed
  })

  ipcMain.handle(IpcInvoke.update.checkAll, () => updateEngine.checkAll())
  ipcMain.handle(IpcInvoke.update.checkOne, (_e, skillId: string) => updateEngine.checkOne(skillId))
  ipcMain.handle(IpcInvoke.update.runOne, (_e, skillId: string) => updateEngine.runOne(skillId))
  ipcMain.handle(IpcInvoke.update.runAll, () => updateEngine.runAll())
  ipcMain.handle(IpcInvoke.update.getSettings, () => updateEngine.getSettings())
  ipcMain.handle(IpcInvoke.update.setSettings, (_e, patch: Partial<UpdateSettings>) =>
    updateEngine.setSettings(patch)
  )

  ipcMain.handle(IpcInvoke.notifications.list, () => notifications.list())
  ipcMain.handle(IpcInvoke.notifications.markRead, (_e, id: string) => {
    notifications.markRead(id)
  })
  ipcMain.handle(IpcInvoke.notifications.markAllRead, () => {
    notifications.markAllRead()
  })
  ipcMain.handle(IpcInvoke.notifications.clear, () => {
    notifications.clear()
  })

  ipcMain.handle(IpcInvoke.secrets.available, () => secretStore.isAvailable())
  ipcMain.handle(IpcInvoke.secrets.has, (_e, key: string) => secretStore.has(key))
  ipcMain.handle(IpcInvoke.secrets.set, (_e, key: string, value: string) => {
    secretStore.set(key, value)
    if (key === GITHUB_TOKEN_KEY) applyGithubTokenEnv(secretStore.get(GITHUB_TOKEN_KEY))
  })
  ipcMain.handle(IpcInvoke.secrets.delete, (_e, key: string) => {
    secretStore.delete(key)
    if (key === GITHUB_TOKEN_KEY) applyGithubTokenEnv(null)
  })
}
