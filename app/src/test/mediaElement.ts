/** An audio element as a browser has it: events come later than the calls, and those of the former source do not come */
export class MediaElementFake extends EventTarget {
  paused = true
  volume = 1
  playbackRate = 1
  defaultPlaybackRate = 1
  error: { code: number } | null = null
  /** Of a source, in seconds; undefined: it does not load */
  lengthOf: (src: string) => number | undefined = () => 60
  /** How long a source takes to load, ms */
  delay = () => 20
  private source = ''
  private isLoaded = false
  private time = 0
  private length = NaN
  private load_ = 0
  private clock = setInterval(() => this.tick(), 250)

  destroy() {
    clearInterval(this.clock)
  }
  /** An empty source is the address of the page */
  get src() {
    return this.source || (this.load_ ? 'http://localhost/' : '')
  }
  set src(value: string) {
    this.source = value
    this.load()
  }
  get duration() {
    return this.length
  }
  get currentTime() {
    return this.time
  }
  set currentTime(value: number) {
    this.time = this.isLoaded ? Math.min(Math.max(0, value), this.length) : value
    this.say('seeked')
  }
  private say(type: string) {
    const load = this.load_
    setTimeout(() => load === this.load_ && this.dispatchEvent(new Event(type)))
  }
  load() {
    const load = ++this.load_
    this.isLoaded = false
    this.paused = true
    this.time = 0
    this.length = NaN
    this.error = null
    setTimeout(() => {
      if (load !== this.load_) return
      const length = this.source ? this.lengthOf(this.source) : undefined
      if (length === undefined) {
        this.error = { code: 4 }
        return void this.dispatchEvent(new Event('error'))
      }
      this.length = length
      this.isLoaded = true
      this.dispatchEvent(new Event('loadedmetadata'))
      this.say('canplay')
      if (!this.paused) this.say('playing')
    }, this.delay())
  }
  async play() {
    if (!this.source) throw new DOMException('', 'NotSupportedError')
    if (!this.paused) return
    if (this.isLoaded && this.time >= this.length) this.time = 0
    this.paused = false
    this.say('play')
    if (this.isLoaded) this.say('playing')
  }
  pause() {
    if (this.paused) return
    this.paused = true
    this.say('timeupdate')
    this.say('pause')
  }
  private tick() {
    if (this.paused || !this.isLoaded) return
    this.time = Math.min(this.length, this.time + 0.25)
    this.say('timeupdate')
    if (this.time < this.length) return
    this.paused = true
    this.say('pause')
    this.say('ended')
  }
}
