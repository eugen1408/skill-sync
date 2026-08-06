import { describe, it, expect } from 'vitest'
import {
  KNOWN_AGENTS,
  CANONICAL_SKILLS_DIR,
  isCanonicalDirAgent,
  canonicalDirAgents,
  selectableGlobalAgents,
  getAgent
} from '../src/shared/domain/agent'

/**
 * Регрессия: UI определял «уже покрытых» агентов через
 * `globalDir.endsWith('agents/skills')`, из-за чего агенты с `.config/agents/skills`
 * (Amp, Replit, Universal) считались покрытыми каноническим каталогом. Их нельзя было
 * выбрать в настройках, симлинк в их каталог не создавался — skills им не доходили.
 */
describe('канонический каталог агентов', () => {
  it('определяется строгим равенством, а не суффиксом', () => {
    const configDirAgents = KNOWN_AGENTS.filter((a) => a.globalDir === '.config/agents/skills')
    expect(configDirAgents.length).toBeGreaterThan(0)
    for (const agent of configDirAgents) {
      expect(isCanonicalDirAgent(agent), agent.id).toBe(false)
      expect(agent.globalDir.endsWith('agents/skills')).toBe(true) // именно этот суффикс и подводил
    }
  })

  it('Amp/Replit/Universal доступны для выбора в настройках', () => {
    const selectable = selectableGlobalAgents().map((a) => a.id)
    for (const id of ['amp', 'replit', 'universal']) {
      expect(getAgent(id), id).toBeDefined()
      expect(selectable, id).toContain(id)
    }
  })

  it('canonicalDirAgents содержит только агентов с каноническим globalDir', () => {
    const canonical = canonicalDirAgents()
    expect(canonical.length).toBeGreaterThan(0)
    for (const agent of canonical) expect(agent.globalDir).toBe(CANONICAL_SKILLS_DIR)
  })

  it('выбираемые и канонические не пересекаются и вместе покрывают всех глобальных', () => {
    const canonical = new Set(canonicalDirAgents().map((a) => a.id))
    const selectable = new Set(selectableGlobalAgents().map((a) => a.id))
    for (const id of selectable) expect(canonical.has(id)).toBe(false)
    const withGlobalDir = KNOWN_AGENTS.filter((a) => a.globalDir).length
    expect(canonical.size + selectable.size).toBe(withGlobalDir)
  })
})
