// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/svelte'
import { tick } from 'svelte'
import type { CatalogEntry } from '@shared/domain/skill'
import { makeCatalogEntry } from './helpers/fixtures'

function entry(id: string, name: string): CatalogEntry {
  return makeCatalogEntry({ id, name })
}

;(window as unknown as { api: unknown }).api = {
  catalog: { query: vi.fn(async () => ({ items: [], total: 0, page: 0, pageSize: 20 })) },
  events: { onCatalogUpdated: () => () => {} }
}

const { ui } = await import('../src/renderer/src/lib/stores/ui.svelte')
const { catalog } = await import('../src/renderer/src/lib/stores/catalog.svelte')
const CatalogPage = (await import('../src/renderer/src/components/CatalogPage.svelte')).default

beforeEach(() => {
  ui.detailId = null
  catalog.result = {
    items: [entry('s1:alpha', 'Alpha'), entry('s1:bravo', 'Bravo')],
    total: 2,
    page: 0,
    pageSize: 20
  }
  catalog.loading = false
})

describe('CatalogPage — открытие карточки', () => {
  it('клик по разным карточкам переключает ui.detailId', async () => {
    const { getByText } = render(CatalogPage)

    getByText('Alpha').click()
    await tick()
    expect(ui.detailId).toBe('s1:alpha')

    getByText('Bravo').click()
    await tick()
    expect(ui.detailId).toBe('s1:bravo')
  })
})

// Регрессия: computeWindow применялся только к плоскому списку, а сгруппированный вид
// (включён по умолчанию) рендерил все N карточек — на тысячах skills это секунды фриза.
describe('CatalogPage — виртуализация сгруппированного вида', () => {
  const MANY = 500

  function fill(count: number): void {
    catalog.result = {
      items: Array.from({ length: count }, (_, i) => entry(`s1:skill${i}`, `Skill${i}`)),
      total: count,
      page: 0,
      pageSize: 100_000
    }
  }

  beforeEach(() => {
    catalog.groupBySource = true
    ui.catalogGroupsOpen = {}
  })

  it('в группе рендерится только окно, а не все записи', async () => {
    fill(MANY)
    const { container } = render(CatalogPage)
    await tick()
    const rendered = container.querySelectorAll('[role="button"][tabindex="0"]')
    // В разметке есть и не-карточные role=button (переключатель группировки), поэтому
    // сравниваем с явным запасом: главное — что это не 500 карточек.
    expect(rendered.length).toBeLessThan(60)
  })

  it('свёрнутая группа не рендерит карточек', async () => {
    fill(MANY)
    const { container, queryByText } = render(CatalogPage)
    await tick()
    expect(queryByText('Skill0')).not.toBeNull()

    ui.catalogGroupsOpen = { other: false }
    await tick()
    expect(queryByText('Skill0')).toBeNull()
    expect(container.querySelectorAll('.devicon-skeleton').length).toBe(0)
  })

  it('плоский вид тоже виртуализирован', async () => {
    catalog.groupBySource = false
    fill(MANY)
    const { container } = render(CatalogPage)
    await tick()
    expect(container.querySelectorAll('[role="button"][tabindex="0"]').length).toBeLessThan(60)
  })
})
