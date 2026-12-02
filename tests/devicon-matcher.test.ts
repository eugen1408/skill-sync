import { describe, it, expect } from 'vitest'
import { getIconForSkill } from '../src/renderer/src/lib/deviconMatcher'

describe('getIconForSkill', () => {
  it('подбирает иконку по конкретной технологии', () => {
    expect(getIconForSkill('swift-concurrency', 'Swift concurrency helper')).toBeTruthy()
    expect(getIconForSkill('official:pptx', 'Работа с презентациями PowerPoint')).toBeTruthy()
  })

  it('null, если ничего не сопоставилось', () => {
    expect(getIconForSkill('zzz-unmatched-name', 'ничего похожего')).toBeNull()
  })

  // Функция вызывается из $derived в Devicon.svelte, то есть на каждый ререндер каждой
  // карточки, и внутри делает линейный проход по ~850 ключам с регулярками.
  it('повторный вызов даёт тот же результат (кэш не искажает подбор)', () => {
    const first = getIconForSkill('svelte5-best-practices', 'Svelte 5 runes')
    for (let i = 0; i < 5; i += 1) {
      expect(getIconForSkill('svelte5-best-practices', 'Svelte 5 runes')).toBe(first)
    }
  })

  it('разные description дают независимые записи кэша', () => {
    const withPython = getIconForSkill('generic-skill', 'python tooling')
    const withoutDesc = getIconForSkill('generic-skill', null)
    expect(withPython).not.toBe(withoutDesc)
    // Повторный запрос первой пары не «залипает» на результате второй.
    expect(getIconForSkill('generic-skill', 'python tooling')).toBe(withPython)
  })

  it('общий термин резолвится после конкретного (fallback-ветка жива)', () => {
    getIconForSkill('react-app', 'react components')
    expect(getIconForSkill('some-testing-skill', 'testing helpers')).toBeTruthy()
  })

  it('UUID-префикс источника не вызывает ложных совпадений по hex-сегментам (напр. -c343- → c)', () => {
    expect(getIconForSkill('532db020-c343-41c0-9c5c-55b251bdce9e:smartapps-ui', null)).toBe('figma')
    expect(getIconForSkill('532db020-c343-41c0-9c5c-55b251bdce9e:unmatched-xyz', null)).toBeNull()
  })
})
