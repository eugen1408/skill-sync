import type { InstallResult, AgentInstallOutcome, InstallStatus } from '@shared/domain/install'
import { makeAppError } from '@shared/domain/error'
import type { ResolvedInstall } from './types'
import type { JobContext } from '../jobs/JobRunner'
import { canonicalSkillPath, agentLinkTargets } from './paths'
import { copyInto, isDirectory, linkOrCopy, pathExists, sameRealPath } from './fsLink'

export interface InstallFromFolderOptions {
  /** 'copy' (по умолчанию, для git-кэша) или 'symlink' (для локальных источников). */
  canonicalMode?: 'copy' | 'symlink'
}

function aggregate(outcomes: AgentInstallOutcome[]): InstallStatus {
  if (outcomes.length === 0) return 'failed'
  if (outcomes.every((o) => o.status === 'skipped')) return 'skipped'
  if (outcomes.some((o) => o.status === 'ok' || o.status === 'skipped')) return 'ok'
  return 'failed'
}

/**
 * Общая установка из локальной папки skill в каноническую модель `.agents/skills`
 * + симлинки в каталоги целевых агентов (fallback — копия).
 * Git-провайдер копирует папку в канон, Local-провайдер ставит симлинк на исходник.
 */
export async function installFromFolder(
  skillFolder: string,
  resolved: ResolvedInstall,
  ctx: JobContext,
  options?: InstallFromFolderOptions
): Promise<InstallResult> {
  const canonicalMode = options?.canonicalMode ?? 'copy'
  const canonical = canonicalSkillPath(resolved.pathCtx, resolved.skillName)
  // Единый источник целевых путей агентов (тот же, что использует previewInstall).
  const targets = agentLinkTargets(resolved.pathCtx, resolved.agents, resolved.skillName)

  if (!resolved.request.force && (await pathExists(canonical))) {
    ctx.log('out', `Уже установлен: ${resolved.skillName}`)
    const outcomes = targets.map<AgentInstallOutcome>(({ agent, linkPath, isCanonical }) => ({
      agent: agent.id,
      status: 'skipped',
      installPath: isCanonical ? canonical : linkPath
    }))
    return {
      skillId: resolved.request.skillId,
      status: 'skipped',
      installedVersion: null,
      outcomes,
      error: null
    }
  }

  if (canonicalMode === 'symlink') {
    if (!(await isDirectory(skillFolder))) {
      throw makeAppError('INSTALL_FAILED', `Каталог skill не найден: ${skillFolder}`)
    }
    if (!(await sameRealPath(skillFolder, canonical))) {
      ctx.progress(20, 'Создание симлинка в канонический каталог…')
      await linkOrCopy(skillFolder, canonical)
    }
  } else {
    ctx.progress(20, 'Копирование в канонический каталог…')
    await copyInto(skillFolder, canonical)
  }

  const outcomes: AgentInstallOutcome[] = []
  let done = 0
  for (const { agent, linkPath, isCanonical } of targets) {
    ctx.throwIfCancelled()
    // Универсальный агент: его каталог и есть канон — skill уже на месте, симлинк не нужен.
    if (isCanonical) {
      outcomes.push({ agent: agent.id, status: 'ok', installPath: canonical })
    } else {
      try {
        await linkOrCopy(canonical, linkPath)
        outcomes.push({ agent: agent.id, status: 'ok', installPath: linkPath })
      } catch {
        outcomes.push({ agent: agent.id, status: 'failed', installPath: null })
      }
    }
    done += 1
    // Канонический каталог `.agents/skills` общий для универсальных агентов (Warp, Zed, Universal…):
    // показываем обобщённое «Основные агенты» вместо имени конкретного агента.
    const label = isCanonical ? 'Основные агенты' : `Агент: ${agent.label}`
    ctx.progress(20 + Math.round((done / targets.length) * 80), label)
  }

  return {
    skillId: resolved.request.skillId,
    status: aggregate(outcomes),
    installedVersion: null,
    outcomes,
    error: null
  }
}
