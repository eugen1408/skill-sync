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
const { sources } = await import('../src/renderer/src/lib/stores/sources.svelte')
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

  it('плоский вид тоже виртуализирован и сохраняет зазор pb-2 (не задаёт height на карточке)', async () => {
    catalog.groupBySource = false
    fill(MANY)
    const { container } = render(CatalogPage)
    await tick()
    const cards = container.querySelectorAll('[role="button"][tabindex="0"]')
    expect(cards.length).toBeLessThan(60)
    // Карточка должна тянуться через h-full внутри обёртки pb-2, а не перебивать её inline height.
    expect((cards[0] as HTMLElement).style.height).toBe('')
  })

  it('после скролла вниз и сжатия списка карточки в сгруппированном виде не пропадают', async () => {
    fill(MANY)
    const { container, queryByText } = render(CatalogPage)
    await tick()

    const scroller = container.querySelector('.overflow-y-auto') as HTMLElement
    Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true })
    Object.defineProperty(scroller, 'scrollTop', {
      value: 20_000,
      writable: true,
      configurable: true
    })
    scroller.dispatchEvent(new Event('scroll'))
    await tick()

    // Резко сжимаем список (имитация поиска/фильтра без повторного onscroll).
    catalog.result = {
      items: [entry('s1:filtered', 'FilteredSkill')],
      total: 1,
      page: 0,
      pageSize: 100_000
    }
    await tick()
    expect(queryByText('FilteredSkill')).not.toBeNull()
  })

  it('сбрасывает scrollTop при размонтировании списка на пустом результате', async () => {
    fill(MANY)
    const { container, queryByText } = render(CatalogPage)
    await tick()

    const scroller = container.querySelector('.overflow-y-auto') as HTMLElement
    Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true })
    Object.defineProperty(scroller, 'scrollTop', {
      value: 20_000,
      writable: true,
      configurable: true
    })
    scroller.dispatchEvent(new Event('scroll'))
    await tick()

    // Список становится пустым (scrollContainer размонтируется), затем снова появляются элементы
    catalog.result = { items: [], total: 0, page: 0, pageSize: 100_000 }
    await tick()
    fill(MANY)
    await tick()
    expect(queryByText('Skill0')).not.toBeNull()
  })

  it('показывает имя источника на карточке и wordmark-иконку для less', async () => {
    sources.items = [
      {
        id: 's1',
        type: 'git',
        name: 'mobile/agent-skills',
        enabled: true,
        config: {
          url: 'git@git.skbkontur.ru:mobile/agent-skills.git',
          ref: null,
          subpath: null,
          authMode: 'ssh',
          localPath: null,
          watch: false
        },
        lastIndexedAt: null,
        status: 'ok',
        lastError: null
      }
    ]
    catalog.result = {
      items: [makeCatalogEntry({ id: 's1:less', name: 'less', sourceId: 's1', sourceType: 'git' })],
      total: 1,
      page: 0,
      pageSize: 100_000
    }
    const { container, queryByText } = render(CatalogPage)
    await tick()
    expect(queryByText('mobile/agent-skills')).not.toBeNull()
    expect(container.querySelector('.devicon-less-plain-wordmark')).not.toBeNull()
    sources.items = []
  })

  it('выносит осиротевшие skills в отдельную группу «Без источника», не смешивая с local', async () => {
    sources.items = [
      {
        id: 'loc1',
        type: 'local',
        name: 'dev-skills',
        enabled: true,
        config: {
          url: null,
          ref: null,
          subpath: null,
          authMode: null,
          localPath: '/tmp/skills',
          watch: false
        },
        lastIndexedAt: null,
        status: 'ok',
        lastError: null
      }
    ]
    catalog.result = {
      items: [
        makeCatalogEntry({
          id: 'loc1:real-local',
          name: 'RealLocal',
          sourceId: 'loc1',
          sourceType: 'local'
        }),
        makeCatalogEntry({
          id: 'installed:orphan-skill',
          name: 'OrphanSkill',
          sourceId: 'installed',
          sourceType: 'local',
          installed: true
        })
      ],
      total: 2,
      page: 0,
      pageSize: 100_000
    }
    const { container, queryAllByText } = render(CatalogPage)
    await tick()

    const summaries = Array.from(container.querySelectorAll('details.group > summary')).map((el) =>
      el.textContent?.trim()
    )
    expect(summaries).toEqual(['local', 'Unknown source'])
    // В заголовке группы + на самой карточке (поэтому ≥ 2 совпадения)
    expect(queryAllByText('Unknown source').length).toBeGreaterThanOrEqual(2)
    sources.items = []
  })

  it('для дубля из другого источника показывает «Installed from ...» и кнопку «Replace»', async () => {
    catalog.result = {
      items: [
        makeCatalogEntry({
          id: 's2:wiki',
          name: 'wiki',
          sourceId: 's2',
          sourceType: 'git',
          installed: false,
          installedInSource: 'skills'
        })
      ],
      total: 1,
      page: 0,
      pageSize: 100_000
    }
    const { queryByText } = render(CatalogPage)
    await tick()
    expect(queryByText('Installed from skills')).not.toBeNull()
    expect(queryByText('Replace')).not.toBeNull()
    expect(queryByText('Install')).toBeNull()
  })
})
