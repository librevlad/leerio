import { describe, expect, it, vi } from 'vitest'

const fs = await vi.importActual<{ readFileSync(path: string, encoding: 'utf8'): string }>('node:fs')
const css = fs.readFileSync('src/style.css', 'utf8')

const token = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(css)![1]!

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light! + 0.05) / (dark! + 0.05)
}

describe('text colours', () => {
  it.each(['bg', 'card', 'card-solid', 'card-hover', 'sidebar'])('small grey text is readable on --%s', (surface) => {
    const weak = contrast(token('t3'), token(surface))
    expect(weak).toBeGreaterThanOrEqual(4.5)
    // and still visibly weaker than the second level of text
    expect(contrast(token('t2'), token(surface)) / weak).toBeGreaterThan(1.3)
  })
})
