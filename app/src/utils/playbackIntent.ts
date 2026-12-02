export type AudioInterruption = 'loss' | 'transient' | 'gain' | 'noisy'

export class PlaybackIntent {
  private generation = 0
  private wanted = false
  private interrupted = false

  start(): number {
    this.generation++
    this.wanted = true
    this.interrupted = false
    return this.generation
  }

  stop(): number {
    this.generation++
    this.wanted = false
    this.interrupted = false
    return this.generation
  }

  get token(): number {
    return this.generation
  }

  allows(token: number): boolean {
    return token === this.generation && this.wanted
  }

  canPlay(token: number): boolean {
    return this.allows(token) && !this.interrupted
  }

  event(token: number, event: AudioInterruption): 'pause' | 'resume' | 'stop' | 'ignore' {
    if (!this.allows(token)) return 'ignore'
    if (event === 'loss' || event === 'noisy') {
      this.stop()
      return 'stop'
    }
    if (event === 'transient') {
      this.interrupted = true
      return 'pause'
    }
    if (event === 'gain' && this.interrupted) {
      this.interrupted = false
      return 'resume'
    }
    return 'ignore'
  }
}
