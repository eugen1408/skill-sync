<script lang="ts">
  import type { CatalogEntry } from '@shared/domain/skill'
  import type { SecurityAudit } from '@shared/domain/audit'
  import { hasAuditData } from '@shared/domain/audit'
  import { api } from '../lib/api'
  import { fly } from 'svelte/transition'
  import { config } from '../lib/stores/config.svelte'
  import { ui } from '../lib/stores/ui.svelte'
  import { toasts } from '../lib/stores/toasts.svelte'
  import {
    updateStatusLabel,
    updateStatusHint,
    sourceTypeLabel,
    riskLabel,
    riskBadgeClass,
    auditProviderLabel,
    formatInstalls,
    truncateMiddle,
    formatDateTime,
    formatDate
  } from '../lib/labels'
  import { t } from '../lib/i18n.svelte'
  import { getAgent, canonicalDirAgents, isCanonicalDirAgent } from '@shared/domain/agent'
  import { getSourceDomain, ORPHAN_SOURCE_ID } from '@shared/domain/source'
  import { sources } from '../lib/stores/sources.svelte'
  import { installWithAuditGuard, uninstallWithConfirm } from '../lib/install'
  import { toggleInSet } from '../lib/toggle'
  import Devicon from './Devicon.svelte'
  import Icon from './Icon.svelte'
  import InfoTip from './InfoTip.svelte'

  let entry = $state<CatalogEntry | null>(null)
  let audit = $state<SecurityAudit | null>(null)
  let officialUrl = $state<string | null>(null)
  let repoUrl = $state<string | null>(null)
  let sourcePath = $state<string | null>(null)
  let canonicalPath = $state<string | null>(null)
  let readmeHtml = $state<string | null>(null)
  // Загрузка описания с skills.sh (аудит) завершена (успех или ошибка) — до этого
  // README-превью не показываем, чтобы не мигать им перед описанием со skills.sh.
  let auditLoaded = $state(false)
  let readmeOpen = $state(false)
  // Описание по умолчанию обрезано (приоритет метаданным/кнопкам); разворачивается кнопкой.
  let descExpanded = $state(false)
  let descEl = $state<HTMLParagraphElement | null>(null)
  let descOverflow = $state(false)
  // Раскрытые карточки провайдеров аудита (детали доступны при наличии summary).
  let openProviders = $state<Set<string>>(new Set())

  // Подстраница провайдера на skills.sh с полными результатами: {skillUrl}/security/{slug}.
  function providerUrl(slug: string): string | null {
    return officialUrl && slug ? `${officialUrl}/security/${encodeURIComponent(slug)}` : null
  }

  function toggleProvider(name: string): void {
    openProviders = toggleInSet(openProviders, name)
  }

  $effect(() => {
    const id = ui.detailId
    if (!id) {
      entry = null
      audit = null
      officialUrl = null
      repoUrl = null
      sourcePath = null
      canonicalPath = null
      readmeHtml = null
      return
    }
    openProviders = new Set()
    audit = null
    officialUrl = null
    repoUrl = null
    sourcePath = null
    canonicalPath = null
    readmeHtml = null
    auditLoaded = false
    readmeOpen = false
    descExpanded = false
    descOverflow = false
    // Каждый вызов обёрнут: даже если какой-то IPC-метод недоступен/бросит, эффект не
    // прервётся синхронно и переключение между карточками продолжит работать (стале-гард
    // применяет ответ, только если выбранный skill не сменился за время запроса).
    refetchEntry(id)
    void run(() => api.catalog.audit(id)).then((a) => {
      if (ui.detailId !== id) return
      if (a !== undefined) audit = a
      auditLoaded = true
    })
    void run(() => api.catalog.officialUrl(id)).then((u) => {
      if (u !== undefined && ui.detailId === id) officialUrl = u
    })
    void run(() => api.catalog.repoUrl(id)).then((u) => {
      if (u !== undefined && ui.detailId === id) repoUrl = u
    })
    void run(() => api.catalog.sourcePath(id)).then((p) => {
      if (p !== undefined && ui.detailId === id) sourcePath = p
    })
    void run(() => api.catalog.canonicalPath(id)).then((p) => {
      if (p !== undefined && ui.detailId === id) canonicalPath = p
    })
    void run(() => api.catalog.readme(id)).then((h) => {
      if (h !== undefined && ui.detailId === id) readmeHtml = h
    })
  })

  // Освежаем запись при обновлении каталога (после установки/обновления/удаления skill),
  // не трогая аудит/README и состояние сворачивания — чтобы статус/версия в карточке не залипали.
  $effect(() => {
    const off = api.events?.onCatalogUpdated?.(() => {
      const id = ui.detailId
      if (id) refetchEntry(id)
    })
    return off ?? undefined
  })

  function refetchEntry(id: string): void {
    void run(() => api.catalog.get(id)).then((e) => {
      if (e !== undefined && ui.detailId === id) {
        if (e === null) {
          ui.closeDetail()
        } else {
          entry = e
          void run(() => api.catalog.canonicalPath(id)).then((p) => {
            if (p !== undefined && ui.detailId === id) canonicalPath = p
          })
        }
      }
    })
  }

  /** Безопасно вызывает IPC: синхронный бросок/отказ → undefined (не валит $effect). */
  function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    return Promise.resolve()
      .then(fn)
      .catch(() => undefined)
  }

  // Описание: собственное описание записи либо (для official) сводка Agent Trust Hub с skills.sh.
  const description = $derived(entry?.description ?? audit?.description ?? null)
  const descriptionFromOfficial = $derived(!entry?.description && !!audit?.description)

  // Определяем, обрезается ли описание (для показа кнопки «Показать полностью»).
  $effect(() => {
    void description // переизмеряем при смене текста
    if (descEl && !descExpanded) descOverflow = descEl.scrollHeight > descEl.clientHeight + 1
  })

  const installations = $derived(entry?.installations ?? [])
  // Общий каталог .agents/skills — отдельной первой строкой «Основные» (canonicalPath из main);
  // агентские симлинки, совпадающие с ним, не дублируем.
  const otherInstalls = $derived(installations.filter((i) => i.installPath !== canonicalPath))

  const detailedSource = $derived.by(() => {
    const e = entry
    if (!e) return ''
    if (e.sourceId === ORPHAN_SOURCE_ID) return t('sourceType.orphan')
    const baseLabel = sourceTypeLabel(e.sourceType)
    const source = sources.items.find((s) => s.id === e.sourceId)
    if (!source) return baseLabel
    if (e.sourceType === 'git') {
      const domain = getSourceDomain(source)
      return `${baseLabel} ${domain}/${source.name}`
    }
    if (e.sourceType === 'local') {
      return `${baseLabel} · ${source.name}`
    }
    return baseLabel
  })

  async function copyText(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
      toasts.push(t('toast.copied'))
    } catch {
      toasts.push(t('toast.copyFailed'), 'error')
    }
  }

  function install(): void {
    const cfg = config.config
    if (!cfg || !entry) return
    void installWithAuditGuard(entry, cfg)
  }

  function reinstall(): void {
    const cfg = config.config
    if (!cfg || !entry) return
    void installWithAuditGuard(entry, cfg, true)
  }

  type TargetAgentLabel = { label: string; hint?: string }

  // Целевые агенты, для которых пойдёт установка (по умолчанию из настроек) — показываем
  // явно, чтобы пользователь не устанавливал не туда (follow-up C1).
  const targetAgentLabels = $derived.by<TargetAgentLabel[]>(() => {
    const explicitIds = config.config?.install.targetAgents ?? []
    const result: TargetAgentLabel[] = []

    // Всегда показываем «Основные»: CLI кладёт skill в канонический `.agents/skills`,
    // поэтому агентам с таким каталогом он доступен без симлинка. Список выводим из
    // KNOWN_AGENTS — захардкоженный разъезжался с таблицей агентов (в нём были и агенты
    // с `.config/agents/skills`, которым skill в действительности не доходил).
    result.push({
      label: t('detail.primary'),
      hint: canonicalDirAgents()
        .map((a) => a.label)
        .join(', ')
    })

    // Добавляем выбранных агентов, которым нужен собственный симлинк.
    for (const id of explicitIds) {
      const a = getAgent(id)
      if (a && isCanonicalDirAgent(a)) continue
      result.push({ label: a ? a.label : id })
    }

    return result
  })
</script>

{#if entry}
  <aside
    transition:fly={{ x: 300, duration: 250 }}
    class="markdown-root flex h-full w-[60%] flex-none flex-col gap-4 overflow-y-auto border-l border-surface-200-800 p-4"
  >
    <div class="flex items-start justify-between gap-2">
      <h2 class="h3 font-bold flex items-center gap-2 overflow-hidden flex-1 mr-4">
        <Devicon skillId={entry.id} description={entry.description} class="text-3xl shrink-0" />
        {#if officialUrl}
          <button
            class="inline-flex min-w-0 items-center gap-1 text-left hover:underline"
            title={t('detail.openPageTitle')}
            onclick={() => void api.shell?.openExternal(officialUrl!)}
          >
            <span class="truncate">{entry.name}</span>
            <Icon name="external" size={16} class="opacity-60" />
          </button>
        {:else}
          <span class="truncate">{entry.name}</span>
        {/if}
      </h2>
      <button
        class="btn btn-sm preset-tonal shrink-0"
        title={t('common.close')}
        onclick={() => ui.closeDetail()}
      >
        <Icon name="close" />
      </button>
    </div>

    {#if description}
      <div>
        <p bind:this={descEl} class="text-sm opacity-80" class:line-clamp-3={!descExpanded}>
          {description}
        </p>
        <div class="mt-1 flex items-center gap-2">
          {#if descriptionFromOfficial}
            <span class="text-xs opacity-40">{t('detail.descriptionFrom')}</span>
          {/if}
          {#if descOverflow || descExpanded}
            <button
              class="ml-auto text-xs text-primary-500 hover:underline"
              onclick={() => (descExpanded = !descExpanded)}
            >
              {descExpanded ? t('detail.collapse') : t('detail.showFull')}
            </button>
          {/if}
        </div>
      </div>
    {/if}

    <!-- README-превью показываем только после загрузки описания со skills.sh (успех/ошибка),
         как раскрываемую секцию — чтобы markdown не мигал перед описанием. -->
    {#if auditLoaded && readmeHtml}
      <div>
        <button
          class="flex w-full items-center gap-2 text-left text-sm font-semibold"
          aria-expanded={readmeOpen}
          onclick={() => (readmeOpen = !readmeOpen)}
        >
          <span>{t('detail.readme')}</span>
          <Icon
            name="chevron"
            size={14}
            class={readmeOpen ? 'opacity-60' : '-rotate-90 opacity-60'}
          />
        </button>
        {#if readmeOpen}
          <div class="markdown mt-2 text-sm opacity-90">
            <!-- eslint-disable-next-line svelte/no-at-html-tags — HTML санитизирован в main -->
            {@html readmeHtml}
          </div>
        {/if}
      </div>
    {/if}

    <dl class="space-y-2 text-sm">
      <div class="flex justify-between gap-4">
        <dt class="shrink-0 opacity-60">{t('detail.source')}</dt>
        <dd>{detailedSource}</dd>
      </div>
      {#if entry.installs != null}
        <div class="flex justify-between gap-4">
          <dt class="shrink-0 opacity-60">{t('detail.installs')}</dt>
          <dd>{formatInstalls(entry.installs)}</dd>
        </div>
      {/if}
      <div class="flex justify-between gap-4">
        <dt class="shrink-0 opacity-60">{t('detail.status')}</dt>
        <dd class="inline-flex items-center gap-1">
          {updateStatusLabel(entry.updateStatus)}
          <InfoTip body={updateStatusHint(entry)} align="right" />
        </dd>
      </div>
      <div class="flex justify-between gap-4">
        <dt class="shrink-0 opacity-60">{t('detail.installedVersion')}</dt>
        {@render versionCell(entry.installations[0]?.installedVersion ?? null)}
      </div>
      <div class="flex justify-between gap-4">
        <dt class="shrink-0 opacity-60">{t('detail.latestVersion')}</dt>
        {@render versionCell(entry.latestVersion)}
      </div>
      <div class="flex justify-between gap-4">
        <dt class="shrink-0 opacity-60">{t('detail.checked')}</dt>
        <dd>{entry.lastCheckedAt ? formatDateTime(entry.lastCheckedAt) : t('common.dash')}</dd>
      </div>
    </dl>

    <div class="flex flex-wrap gap-2">
      {#if officialUrl}
        <button
          class="btn btn-sm preset-tonal gap-1"
          onclick={() => void api.shell?.openExternal(officialUrl!)}
        >
          <Icon name="external" />
          {t('detail.openOnSkillsSh')}
        </button>
      {/if}
      {#if repoUrl}
        <button
          class="btn btn-sm preset-tonal gap-1"
          onclick={() => void api.shell?.openExternal(repoUrl!)}
        >
          <Icon name="external" />
          {t('detail.openRepo')}
        </button>
      {/if}
      {#if sourcePath}
        <button
          class="btn btn-sm preset-tonal gap-1"
          title={sourcePath}
          onclick={() => void api.shell?.openPath(sourcePath!)}
        >
          <Icon name="external" />
          {t('detail.openSourceFolder')}
        </button>
      {/if}
    </div>

    {#if hasAuditData(audit) && audit}
      <div>
        <div class="mb-2 flex items-center gap-2">
          <p class="text-sm font-semibold">{t('detail.security')}</p>
          <span class="badge {riskBadgeClass(audit.worstRisk)}">{riskLabel(audit.worstRisk)}</span>
        </div>
        <ul class="space-y-2 text-sm">
          {#each audit.providers as p (p.provider)}
            {@const secUrl = providerUrl(p.slug)}
            {@const hasDetails = !!p.summary || !!p.analyzedAt || !!secUrl}
            {@const open = openProviders.has(p.provider)}
            <li class="rounded border border-surface-200-800">
              <!-- Раскрывается при наличии деталей: краткая сводка API + ссылка на подстраницу
                   skills.sh (/security/{slug}), где лежат полные результаты проверки. -->
              <button
                class="flex w-full items-center gap-2 p-2 text-left"
                class:cursor-default={!hasDetails}
                aria-expanded={open}
                disabled={!hasDetails}
                onclick={() => toggleProvider(p.provider)}
              >
                <span class="font-medium">{auditProviderLabel(p.provider)}</span>
                <span class="badge {riskBadgeClass(p.risk)} ml-auto">{riskLabel(p.risk)}</span>
                {#if hasDetails}
                  <Icon
                    name="chevron"
                    size={14}
                    class={open ? 'opacity-60' : '-rotate-90 opacity-60'}
                  />
                {/if}
              </button>
              {#if open && hasDetails}
                <div class="space-y-1 border-t border-surface-200-800 p-2">
                  {#if p.summary}
                    <p class="text-xs opacity-70">{p.summary}</p>
                  {/if}
                  {#if p.analyzedAt}
                    <p class="text-xs opacity-40">
                      {t('detail.checkedOn', { date: formatDate(p.analyzedAt) })}
                    </p>
                  {/if}
                  {#if secUrl}
                    <button
                      class="inline-flex items-center gap-1 text-xs text-primary-500 hover:underline"
                      onclick={() => void api.shell?.openExternal(secUrl)}
                    >
                      {t('detail.fullResults')}
                      <Icon name="external" size={12} />
                    </button>
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
        <p class="mt-1 text-xs opacity-50">{t('detail.auditData')}</p>
      </div>
    {/if}

    {#snippet versionCell(value: string | null)}
      {#if value}
        <dd class="min-w-0 text-right">
          <button
            class="max-w-full truncate font-mono text-xs hover:underline"
            title={t('detail.copyTitle', { value })}
            onclick={() => void copyText(value)}
          >
            {truncateMiddle(value)}
          </button>
        </dd>
      {:else}
        <dd class="text-right font-mono text-xs">{t('common.dash')}</dd>
      {/if}
    {/snippet}

    {#snippet installRow(label: string, path: string, isSymlink: boolean, isPrimary = false)}
      <li class="flex items-center gap-2">
        <span class="shrink-0">{label}</span>
        <span class="flex min-w-0 items-center gap-1">
          {#if isSymlink}
            <span class="truncate text-left text-xs opacity-60" title={path}>
              {path}
            </span>
          {:else}
            <button
              class="truncate text-left text-xs opacity-60 hover:underline"
              title={path}
              onclick={() => void api.shell?.openPath(path)}
            >
              {path}
            </button>
            <button
              class="shrink-0 text-[#0098ff] opacity-80 hover:opacity-100"
              title={t('detail.openInVscode')}
              onclick={() => void api.shell?.openInEditor(path)}
            >
              <Icon name="vscode" size={15} />
            </button>
          {/if}

          {#if isPrimary}
            <span class="badge preset-tonal-primary shrink-0 text-[0.65rem]"
              >{t('detail.original')}</span
            >
          {:else if isSymlink}
            <span class="badge preset-tonal shrink-0 text-[0.65rem]">{t('detail.linkBadge')}</span>
          {/if}
        </span>
      </li>
    {/snippet}

    {#if entry.installed && (canonicalPath || installations.length > 0)}
      <div>
        <p class="mb-1 flex items-center gap-1.5 text-sm font-semibold">
          {t('detail.installedForAgents')}
          <InfoTip
            title={t('help.tip.installedForAgents.title')}
            body={t('help.tip.installedForAgents.body')}
          />
        </p>
        <ul class="space-y-1 text-sm">
          {#if canonicalPath}
            {@render installRow(t('detail.primary'), canonicalPath, false, true)}
          {/if}
          {#each otherInstalls as inst (inst.agent)}
            {@render installRow(inst.agent, inst.installPath, inst.isSymlink, false)}
          {/each}
        </ul>
      </div>
    {/if}

    {#if !entry.installed && entry.sourceId !== ORPHAN_SOURCE_ID}
      {@const parts = t('install.willInstallFor', { agents: '|||' }).split('|||')}
      <p class="mt-auto pt-2 text-xs opacity-70">
        {parts[0]}
        {#each targetAgentLabels as item, i}
          <span class="inline-flex items-center align-bottom gap-0.5">
            <span>{item.label}</span>
            {#if item.hint}
              <InfoTip body={item.hint} />
            {/if}
          </span>{#if i < targetAgentLabels.length - 1},&nbsp;{/if}
        {/each}
        {#if targetAgentLabels.length === 0}
          {t('common.dash')}
        {/if}
        {parts[1] || ''}
        <button
          class="ml-1 underline decoration-dotted hover:opacity-100"
          onclick={() => ui.go('settings')}
        >
          {t('install.changeAgents')}
        </button>
      </p>
    {/if}

    {#if !entry.installed && entry.installedInSource}
      <p class="rounded border border-surface-300-700 bg-surface-100-900 px-3 py-2 text-xs">
        {t('detail.installedInOtherNotice', { source: entry.installedInSource })}
      </p>
    {/if}

    <div class="flex flex-wrap gap-2 pt-2" class:mt-auto={entry.installed || entry.hasUpdate}>
      {#if entry.hasUpdate}
        <button
          class="btn btn-sm preset-filled-warning-500"
          onclick={() => toasts.guard(() => api.update.runOne(entry!.id), t('error.updateStart'))}
        >
          {t('action.update')}
        </button>
      {:else if !entry.installed && entry.sourceId !== ORPHAN_SOURCE_ID}
        <div class="flex items-center gap-2">
          <button
            class="btn btn-sm {entry.installedInSource
              ? 'preset-tonal'
              : 'preset-filled-primary-500'}"
            onclick={install}
          >
            {entry.installedInSource ? t('action.replace') : t('action.install')}
          </button>
          <button
            class="btn-icon btn-sm preset-tonal"
            title={t('action.hide')}
            onclick={() =>
              toasts.guard(() => {
                ui.closeDetail()
                return api.source.hideSkill(entry!.sourceId, entry!.name)
              }, t('common.error'))}
          >
            <Icon name="eye-off" size={16} />
          </button>
        </div>
      {/if}
      {#if entry.installed}
        <button class="btn btn-sm preset-tonal-primary" onclick={reinstall}
          >{t('action.reinstall')}</button
        >
        <button
          class="btn btn-sm preset-tonal-error gap-1"
          onclick={() => void uninstallWithConfirm(entry!)}
        >
          <Icon name="trash" size={14} />
          {t('action.remove')}
        </button>
      {/if}
    </div>
  </aside>
{/if}

<style>
  /* Стили для {@html} рендера markdown (санитизирован в main). */
  .markdown :global(h1),
  .markdown :global(h2),
  .markdown :global(h3) {
    font-weight: 600;
    margin: 0.6em 0 0.3em;
    line-height: 1.3;
  }
  .markdown :global(h1) {
    font-size: 1.15rem;
  }
  .markdown :global(h2) {
    font-size: 1.05rem;
  }
  .markdown :global(h3) {
    font-size: 1rem;
  }
  .markdown :global(p) {
    margin: 0.4em 0;
  }
  .markdown :global(ul),
  .markdown :global(ol) {
    margin: 0.4em 0;
    padding-left: 1.2em;
    list-style: revert;
  }
  .markdown :global(a) {
    color: var(--color-primary-500);
    text-decoration: underline;
  }
  .markdown :global(code) {
    font-family: ui-monospace, monospace;
    font-size: 0.85em;
    background: color-mix(in oklab, currentColor 12%, transparent);
    padding: 0.05em 0.3em;
    border-radius: 0.25rem;
  }
  .markdown :global(pre) {
    background: color-mix(in oklab, currentColor 10%, transparent);
    padding: 0.6em 0.8em;
    border-radius: 0.4rem;
    overflow-x: auto;
    margin: 0.5em 0;
  }
  .markdown :global(pre code) {
    background: none;
    padding: 0;
  }
  .markdown :global(table) {
    border-collapse: collapse;
    margin: 0.6em 0;
    display: block;
    overflow-x: auto;
    font-size: 0.9em;
  }
  .markdown :global(th),
  .markdown :global(td) {
    border: 1px solid color-mix(in oklab, currentColor 20%, transparent);
    padding: 0.3em 0.6em;
    text-align: left;
  }
  .markdown :global(th) {
    background: color-mix(in oklab, currentColor 8%, transparent);
    font-weight: 600;
  }
  /* YAML-фронтматтер: узкая колонка ключей, значение слева — читается как key/value. */
  .markdown :global(table.frontmatter) {
    display: table;
    width: 100%;
  }
  .markdown :global(table.frontmatter th) {
    width: 1%;
    white-space: nowrap;
    text-align: right;
    vertical-align: top;
  }
  .markdown :global(blockquote) {
    border-left: 3px solid color-mix(in oklab, currentColor 25%, transparent);
    padding-left: 0.8em;
    opacity: 0.8;
    margin: 0.5em 0;
  }
  .markdown :global(hr) {
    border: none;
    border-top: 1px solid color-mix(in oklab, currentColor 20%, transparent);
    margin: 0.8em 0;
  }
</style>
