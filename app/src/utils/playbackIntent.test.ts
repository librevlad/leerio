import { describe, expect, it } from 'vitest'
import { PlaybackIntent } from './playbackIntent'

describe('playback interruption', () => {
  it('resumes only an interrupted current playback intent', () => {
    const intent = new PlaybackIntent()
    const token = intent.start()
    expect(intent.event(token, 'gain')).toBe('ignore')
    expect(intent.event(token, 'transient')).toBe('pause')
    expect(intent.canPlay(token)).toBe(false)
    expect(intent.event(token, 'gain')).toBe('resume')
    expect(intent.canPlay(token)).toBe(true)
    expect(intent.event(token, 'gain')).toBe('ignore')
  })

  it('manual pause and a new chapter defeat a delayed gain', () => {
    const intent = new PlaybackIntent()
    const first = intent.start()
    intent.event(first, 'transient')
    intent.stop()
    expect(intent.event(first, 'gain')).toBe('ignore')
    const next = intent.start()
    expect(intent.event(first, 'gain')).toBe('ignore')
    expect(intent.allows(next)).toBe(true)
  })

  it('a permanent loss or noisy route never auto-resumes', () => {
    const intent = new PlaybackIntent()
    const first = intent.start()
    expect(intent.event(first, 'loss')).toBe('stop')
    expect(intent.event(first, 'gain')).toBe('ignore')
    const next = intent.start()
    expect(intent.event(next, 'noisy')).toBe('stop')
    expect(intent.event(next, 'gain')).toBe('ignore')
  })
})
