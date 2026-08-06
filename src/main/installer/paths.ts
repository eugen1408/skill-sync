import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { makeAppError } from '@shared/domain/error'
import type { InstallScope } from '@shared/domain/config'
import type { AgentInfo } from '@shared/domain/agent'
import { agentDir } from '@shared/domain/agent'
import { resolveGlobalAgentSkillsDir } from '../agentPaths'

export interface PathContext {
  scope: InstallScope
  home: string
  cwd: string
  /** Переопределение базового каталога установки из настроек (InstallSettings.installDir). */
  installDir?: string | null
}

export function defaultPathContext(scope: InstallScope): PathContext {
  return { scope, home: homedir(), cwd: process.cwd() }
}

/** Настройки установки (scope + installDir) — единственный источник контекста путей. */
export interface InstallPathSettings {
  scope: InstallScope
  installDir?: string | null
}

/**
 * Контекст путей из настроек приложения. Нужен, чтобы «канонический путь» считался
 * одинаково и установщиком, и IPC: раньше обработчик `catalog:canonicalPath` собирал
 * `.agents/skills` руками и игнорировал `install.scope`, поэтому для проектного scope
 * показывал несуществующий глобальный путь.
 */
export function pathContextFromSettings(settings: InstallPathSettings): PathContext {
  const ctx = defaultPathContext(settings.scope)
  ctx.installDir = settings.installDir ?? null
  return ctx
}

function baseDir(ctx: PathContext): string {
  if (ctx.installDir) return ctx.installDir
  return ctx.scope === 'global' ? ctx.home : ctx.cwd
}

/**
 * Безопасное имя папки skill: имя приходит из frontmatter `SKILL.md` источника, то есть
 * из недоверенных данных, а затем попадает в `join()` и в рекурсивное удаление при
 * переустановке. `../../x` уводил канонический путь за пределы `.agents/skills`.
 */
export function isSafeSkillName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false
  if (name.length > 255) return false
  return !/[/\\]/.test(name) && !/[\u0000-\u001f]/.test(name)
}

export function assertSafeSkillName(name: string): string {
  if (!isSafeSkillName(name)) {
    throw makeAppError('INSTALL_FAILED', `Недопустимое имя skill: ${JSON.stringify(name)}`)
  }
  return name
}

/** Относительный путь внутри источника без выхода наверх (`..`) и без абсолютных путей. */
export function isSafeSourceRef(ref: string): boolean {
  if (ref === '.' || ref === '') return true
  if (isAbsolute(ref) || /^[A-Za-z]:/.test(ref)) return false
  if (/[\u0000-\u001f]/.test(ref)) return false
  return !ref.split(/[/\\]/).some((segment) => segment === '..')
}

/**
 * Каталог папки skill внутри источника: `base` + `sourceRef` (для корня источника
 * `sourceRef` равен `'.'` либо пуст). Правило дублировалось в шести местах —
 * у провайдеров установки, в resolveContext, readmeService, IPC и стратегии версий,
 * поэтому и проверка на выход за пределы источника делается здесь, один раз.
 */
export function resolveSourceSkillDir(base: string, sourceRef: string | null | undefined): string {
  const ref = sourceRef?.trim()
  if (!ref || ref === '.') return base
  if (!isSafeSourceRef(ref)) {
    throw makeAppError('INSTALL_FAILED', `Недопустимый путь внутри источника: ${ref}`)
  }
  return join(base, ref)
}

/** Канонический каталог skills (модель CLI `.agents/skills`) — источник истины для симлинков. */
export function canonicalSkillsDir(ctx: PathContext): string {
  return join(baseDir(ctx), '.agents', 'skills')
}

export function canonicalSkillPath(ctx: PathContext, skillName: string): string {
  // Последняя линия защиты: этот путь используется и для копирования, и для рекурсивного
  // удаления при переустановке/удалении skill.
  return join(canonicalSkillsDir(ctx), assertSafeSkillName(skillName))
}

/** Каталог skills конкретного агента для scope (куда ставится симлинк на канонический путь). */
export function agentSkillsDir(ctx: PathContext, agent: AgentInfo): string {
  // Глобальный scope без явного installDir учитывает env-оверрайды каталогов агентов (CLI).
  if (ctx.scope === 'global' && !ctx.installDir) {
    return resolveGlobalAgentSkillsDir(agent, ctx.home)
  }
  return join(baseDir(ctx), agentDir(agent, ctx.scope))
}

export function agentSkillPath(ctx: PathContext, agent: AgentInfo, skillName: string): string {
  return join(agentSkillsDir(ctx, agent), skillName)
}

/**
 * Универсальный агент для текущего scope: его каталог совпадает с каноническим `.agents/skills`.
 * Для таких агентов симлинк не нужен (skill уже лежит в каноне) и удалять его нельзя.
 */
export function isCanonicalAgentDir(ctx: PathContext, agent: AgentInfo): boolean {
  return agentSkillsDir(ctx, agent) === canonicalSkillsDir(ctx)
}

/** Целевой путь симлинка агента + признак «универсального» (канонического) каталога. */
export interface AgentLinkTarget {
  agent: AgentInfo
  linkPath: string
  isCanonical: boolean
}

/**
 * Единый источник истины по целевым путям агентов для skill: используется и установкой
 * (installFromFolder), и предпросмотром (previewInstall), чтобы preview не расходился с ФС.
 */
export function agentLinkTargets(
  ctx: PathContext,
  agents: AgentInfo[],
  skillName: string
): AgentLinkTarget[] {
  return agents.map((agent) => ({
    agent,
    linkPath: agentSkillPath(ctx, agent, skillName),
    isCanonical: isCanonicalAgentDir(ctx, agent)
  }))
}
