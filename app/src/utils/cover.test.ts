import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { smallCover } from './cover'

const picture = { width: 4000, height: 3000, broken: false }
const drawn = vi.fn()

beforeEach(() => {
  Object.assign(picture, { width: 4000, height: 3000, broken: false })
  drawn.mockClear()
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      naturalWidth = picture.width
      naturalHeight = picture.height
      decode = async () => {
        if (picture.broken) throw new DOMException('broken', 'EncodingError')
      }
    },
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillRect: vi.fn(),
    drawImage: drawn,
  } as unknown as null)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((type) => `data:${type};base64,small`)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('smallCover', () => {
  it.each([
    [4000, 3000, 600, 450],
    [1500, 3000, 300, 600],
    [200, 100, 200, 100],
  ])('%i×%i becomes a %i×%i JPEG', async (width, height, w, h) => {
    Object.assign(picture, { width, height })
    expect(await smallCover(new Blob())).toBe('data:image/jpeg;base64,small')
    expect(drawn).toHaveBeenCalledWith(expect.anything(), 0, 0, w, h)
  })

  it('rejects what is not a picture', async () => {
    picture.broken = true
    await expect(smallCover(new Blob(['text']))).rejects.toThrow()
  })
})
