// Матчеры jest-dom для тестов компонентов (безвредны для node-тестов).
import '@testing-library/jest-dom/vitest'

// Один setupFiles обслуживает и node-, и jsdom-окружение, а `tests/setup.ts` лежит в
// tsconfig.node.json (без DOM-библиотек) — поэтому к браузерным глобалам обращаемся через
// globalThis, не по имени типа.
const g = globalThis as Record<string, any>

// jsdom не реализует Web Animations API, а Svelte 5 вызывает element.animate() для
// transition:fly/fade. Без стаба исключение возникает при флаше эффектов монтирования и
// вешает планировщик Svelte: компонент отрисуется, но последующие обновления не дойдут до DOM.
if (g.Element && !g.Element.prototype.animate) {
  g.Element.prototype.animate = () => ({
    finished: Promise.resolve(),
    currentTime: 0,
    startTime: 0,
    playState: 'finished',
    cancel() {},
    finish() {},
    play() {},
    pause() {},
    reverse() {},
    addEventListener() {},
    removeEventListener() {}
  })
}

// jsdom не предоставляет ResizeObserver (нужен bind:clientHeight виртуализации каталога).
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
}
