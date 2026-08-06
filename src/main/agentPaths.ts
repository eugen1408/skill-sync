import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import type { AgentInfo } from '@shared/domain/agent'

/**
 * Путь глобального lock CLI: `$XDG_STATE_HOME/skills/.skill-lock.json`, иначе
 * `~/.agents/.skill-lock.json`. Единственное место, где это правило зафиксировано —
 * раньше та же логика дублировалась в version/lock.ts и в ConfigStore.
 */
export function globalLockPath(
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): string {
  const xdg = env.XDG_STATE_HOME
  if (xdg) return join(xdg, 'skills', '.skill-lock.json')
  return join(home, '.agents', '.skill-lock.json')
}

/**
 * Абсолютный каталог skills агента в глобальном scope с учётом env-оверрайдов CLI
 * (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `XDG_CONFIG_HOME`). Если переменная не задана —
 * дефолт `home/<globalDir>`. Относительное значение env трактуется относительно home.
 */
export function resolveGlobalAgentSkillsDir(
  agent: AgentInfo,
  home: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  if (!agent.globalDir) {
    throw new Error(`Agent ${agent.id} does not support global scope installations`)
  }
  const raw = agent.globalEnvVar ? env[agent.globalEnvVar]?.trim() : undefined
  if (raw) {
    const base = isAbsolute(raw) ? raw : join(home, raw)
    return join(base, agent.globalEnvSuffix ?? agent.globalDir)
  }
  return join(home, agent.globalDir)
}
