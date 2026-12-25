import { expect, it } from 'vitest'

const views = import.meta.glob<string>('../**/*.vue', { query: '?raw', import: 'default', eager: true })

/** `.safe-top` and `.safe-bottom` set the padding themselves: a utility on the same element is lost */
it('padding is not lost beside a safe area', () => {
  const lost = Object.entries(views).flatMap(([file, source]) =>
    [...source.matchAll(/class="([^"]*)"/g)]
      .map(([, classes]) => classes!.split(/\s+/))
      .filter(
        (all) =>
          (all.includes('safe-top') && all.some((c) => /^(p|py|pt)-/.test(c))) ||
          (all.includes('safe-bottom') && all.some((c) => /^(p|py|pb)-/.test(c))) ||
          (all.includes('safe-x') && all.some((c) => /^(p|px|pl|pr)-/.test(c))),
      )
      .map((all) => `${file}: ${all.join(' ')}`),
  )
  expect(lost).toEqual([])
})
