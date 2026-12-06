// The opening plays the real recording, sped up, with small sounds on its strokes; then the board
// settles into the page as a pinned sheet, and the rest unfolds as it scrolls in.
const $ = (selector, root = document) => root.querySelector(selector)
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
const html = document.documentElement
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
html.classList.add('js')

// A damped spring, sampled into a CSS linear() easing. Overshoot comes from damping below critical.
function spring({ stiffness, damping }) {
  const omega = Math.sqrt(stiffness)
  const zeta = damping / (2 * omega)
  const omega_d = omega * Math.sqrt(1 - zeta * zeta)
  const seconds = 13.8 / damping
  const points = []
  for (let n = 0; n <= 64; n++) {
    const t = (n / 64) * seconds
    const x = 1 - Math.exp(-zeta * omega * t) * (Math.cos(omega_d * t) + ((zeta * omega) / omega_d) * Math.sin(omega_d * t))
    points.push(x.toFixed(4))
  }
  points[64] = '1'
  return { easing: `linear(${points.join(', ')})`, ms: Math.round(seconds * 1000) }
}
const springs = {
  bouncy: spring({ stiffness: 190, damping: 13 }),
  soft: spring({ stiffness: 140, damping: 17 }),
  sheet: spring({ stiffness: 95, damping: 13.5 }),
}
if (CSS.supports('animation-timing-function', 'linear(0, 1)')) {
  html.style.setProperty('--spring', springs.bouncy.easing)
  html.style.setProperty('--spring-ms', springs.bouncy.ms + 'ms')
  html.style.setProperty('--soft', springs.soft.easing)
  html.style.setProperty('--soft-ms', springs.soft.ms + 'ms')
} else {
  springs.sheet.easing = 'cubic-bezier(.22, 1.2, .36, 1)'
}
html.style.setProperty('--sheet-ms', springs.sheet.ms + 'ms')

// Sounds, made in the browser. A browser lets a page play sound only after a click or a key.
// `loud`, when the person asks for sound: an iPhone then plays it as it plays a video's, with its
// ringer switched to silent too; otherwise the page's sound gives way to the switch and to music.
const sound = {
  context: null,
  out: null,
  noise: null,
  on: true,
  last: new Map(),
  wake(loud = false) {
    if (loud && navigator.audioSession) navigator.audioSession.type = 'playback'
    if (!this.context) {
      const Context = window.AudioContext || window.webkitAudioContext
      if (!Context) return
      this.context = new Context()
      const squeeze = this.context.createDynamicsCompressor()
      squeeze.threshold.value = -16
      squeeze.ratio.value = 4
      this.out = this.context.createGain()
      this.out.gain.value = this.on ? 0.6 : 0
      this.out.connect(squeeze)
      squeeze.connect(this.context.destination)
      const length = this.context.sampleRate * 2
      this.noise = this.context.createBuffer(1, length, this.context.sampleRate)
      const data = this.noise.getChannelData(0)
      for (let n = 0; n < length; n++) data[n] = Math.random() * 2 - 1
    }
    // Suspended until a press, or interrupted by a call.
    if (this.context.state !== 'running') this.context.resume()
  },
  ready() {
    return this.on && this.context && this.context.state === 'running'
  },
  set(on) {
    this.on = on
    if (this.out) this.out.gain.setTargetAtTime(on ? 0.6 : 0, this.context.currentTime, 0.04)
  },
}

function tone(frequency, { type = 'sine', at = 0, dur = 0.2, gain = 0.2, to = 0, glide = dur, attack = 0.006, hold = false, vibrato = 0 } = {}) {
  const context = sound.context
  const t = context.currentTime + at
  const oscillator = context.createOscillator()
  oscillator.type = type
  oscillator.frequency.setValueAtTime(frequency, t)
  if (to) oscillator.frequency.exponentialRampToValueAtTime(to, t + glide)
  const level = context.createGain()
  level.gain.setValueAtTime(0.0001, t)
  level.gain.linearRampToValueAtTime(gain, t + attack)
  if (hold) level.gain.setValueAtTime(gain, Math.max(t + attack, t + dur - 0.08))
  level.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  if (vibrato) {
    const wobble = context.createOscillator()
    const depth = context.createGain()
    wobble.frequency.value = 6.5
    depth.gain.value = vibrato
    wobble.connect(depth)
    depth.connect(oscillator.frequency)
    wobble.start(t)
    wobble.stop(t + dur + 0.05)
  }
  oscillator.connect(level)
  level.connect(sound.out)
  oscillator.start(t)
  oscillator.stop(t + dur + 0.05)
}

function hiss({ at = 0, dur = 0.2, frequency = 3000, to = 0, q = 1, gain = 0.06, type = 'bandpass', grain = false, attack = 0.01 } = {}) {
  const context = sound.context
  const t = context.currentTime + at
  const source = context.createBufferSource()
  source.buffer = sound.noise
  source.loop = true
  const filter = context.createBiquadFilter()
  filter.type = type
  filter.frequency.setValueAtTime(frequency, t)
  if (to) filter.frequency.exponentialRampToValueAtTime(to, t + dur)
  filter.Q.value = q
  const level = context.createGain()
  if (grain) {
    // A pencil's scratch: the level jumps about, as the lead catches the paper's tooth.
    const steps = Math.max(8, Math.round(dur * 44))
    const curve = new Float32Array(steps)
    for (let n = 0; n < steps; n++) {
      const edge = Math.min(1, n / 2, (steps - 1 - n) / 2)
      curve[n] = gain * edge * (0.3 + 0.7 * Math.random())
    }
    level.gain.setValueCurveAtTime(curve, t, dur)
  } else {
    level.gain.setValueAtTime(0.0001, t)
    level.gain.linearRampToValueAtTime(gain, t + attack)
    level.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  }
  source.connect(filter)
  filter.connect(level)
  level.connect(sound.out)
  source.start(t, Math.random() * 1.5)
  source.stop(t + dur + 0.05)
}

const scale = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51, 1567.98, 1760]
let step = 0
const next_note = () => scale[step++ % 6]

const voices = {
  tok: (f, at = 0) => { tone(f, { at, dur: 0.24, gain: 0.2 }); tone(f * 4.01, { at, dur: 0.05, gain: 0.03 }) },
  scribble: (dur, at = 0, gain = 0.07) => hiss({ at, dur, frequency: 3300, q: 0.9, gain, grain: true }),
  whistle: (from, to, dur, at = 0) => tone(from, { at, dur, to, glide: dur * 0.92, gain: 0.07, attack: 0.05, hold: true, vibrato: from * 0.025 }),
  hmm: (at = 0) => { tone(392, { type: 'triangle', at, dur: 0.15, gain: 0.15 }); tone(392, { type: 'triangle', at: at + 0.15, dur: 0.34, gain: 0.15, to: 640, glide: 0.22 }) },
  plink: (f, at = 0) => { tone(f, { at, dur: 0.55, gain: 0.11 }); tone(f * 2, { at, dur: 0.22, gain: 0.035 }) },
  pop: (f = 700, at = 0) => tone(f, { at, dur: 0.12, gain: 0.17, to: f * 1.9, glide: 0.07 }),
  whoosh: (at = 0, dur = 0.7) => hiss({ at, dur, frequency: 320, to: 2600, q: 0.7, gain: 0.09, attack: dur * 0.55 }),
  thup: (at = 0, gain = 0.32) => { tone(170, { at, dur: 0.2, gain, to: 58, glide: 0.15 }); hiss({ at, dur: 0.06, frequency: 900, q: 0.5, gain: 0.07, type: 'lowpass' }) },
  rip: (at = 0) => hiss({ at, dur: 0.17, frequency: 1900, q: 0.6, gain: 0.06, type: 'highpass', grain: true }),
  fwip: (at = 0) => hiss({ at, dur: 0.14, frequency: 1300, to: 500, q: 1.4, gain: 0.07 }),
  tada: (at = 0) => [523.25, 659.25, 783.99, 1046.5].forEach((f, n) => voices.plink(f, at + n * 0.08)),
  sprout: (at = 0) => [440, 554.37, 659.25, 880, 1108.73].forEach((f, n) => voices.pop(f, at + n * 0.065)),
  bloops: (at = 0) => { voices.pop(520, at); voices.pop(780, at + 0.13) },
  tick: () => tone(1750, { dur: 0.035, gain: 0.03 }),
}

// What each part plays as it unfolds, delayed to match its own animation.
const cues_for = {
  pop: (at) => voices.pop(next_note(), at),
  draw: (at) => { voices.tok(next_note(), at + 0.12); voices.scribble(0.55, at + 0.12, 0.05) },
  whistle: (at) => voices.whistle(520, 940, 0.34, at + 0.12),
  land: (at) => { voices.fwip(at); voices.thup(at + 0.2, 0.2) },
  scribble: (at) => voices.scribble(1.1, at + 0.38, 0.045),
  sprout: (at) => voices.sprout(at + 0.1),
  tada: (at) => voices.tada(at + 0.1),
  bloops: (at) => voices.bloops(at + 0.12),
}

function play(name, at = 0) {
  if (!sound.ready()) return
  // Parts that come in together each keep their sound; a fast scroll doesn't pile the same one up.
  const when = performance.now() + at * 1000
  if (Math.abs(when - (sound.last.get(name) ?? -1e9)) < 70) return
  sound.last.set(name, when)
  cues_for[name]?.(at)
}

// The opening.
const video = $('#opening')
const sheet = $('#sheet')
const play_button = $('#play')
const timing = await fetch('media/opening.json').then((response) => response.json())
await document.fonts.ready

const cues = []
{
  const ring = timing.strokes.find(([from, to]) => to - from > 1)
  timing.strokes.filter(([from]) => from < ring[0] - 0.1).forEach(([from, to], n) => {
    cues.push({ at: from, run: () => { voices.tok(scale[n % scale.length]); voices.scribble(Math.min(0.8, to - from + 0.08)) } })
  })
  cues.push({ at: ring[0], run: () => { voices.whistle(300, 960, ring[1] - ring[0]); voices.scribble(ring[1] - ring[0], 0, 0.05) } })
  cues.sort((a, b) => a.at - b.at)
}

let phase = 'ready'
let intro_transform = ''
let next_cue = 0

function fit_sheet() {
  sheet.style.transform = 'none'
  html.style.setProperty('--sheet-w', '1104px')
  const top = sheet.getBoundingClientRect().top + scrollY
  const room = Math.min(innerWidth, 1440) - (innerWidth > 1100 ? 128 : 56)
  // Keep the circled word in view once the board has settled: its ring ends ~56% down the sheet.
  const by_height = ((innerHeight - 12 - top) / 0.58) * (1104 / 775)
  const width = Math.round(Math.max(600, Math.min(1104, room, by_height)))
  html.style.setProperty('--sheet-w', width + 'px')
}

// The opening was recorded at the iPad's own size, 1180 by 820 points at 2x.
const recording_px = 2360

function place_intro() {
  fit_sheet()
  const box = sheet.getBoundingClientRect()
  const margin = Math.max(18, Math.min(innerWidth, innerHeight) * 0.035)
  const fill = Math.min((innerWidth - 2 * margin) / box.width, (innerHeight - 2 * margin) / box.height)
  // No larger than the recording's own pixels: past them the opening is stretched, and soft.
  const native = (video.videoWidth || recording_px) / devicePixelRatio / video.getBoundingClientRect().width
  const size = Math.min(fill, Math.max(1, native))
  const dx = innerWidth / 2 - (box.left + box.width / 2)
  const dy = innerHeight / 2 - (box.top + box.height / 2)
  const place = (x, y) => {
    intro_transform = `translate(${x}px, ${y}px) scale(${size}) rotate(0deg)`
    sheet.style.transform = intro_transform
  }
  place(dx, dy)

  // On whole device pixels: between them, the recording's lines are smeared across two.
  const shown = video.getBoundingClientRect()
  const off = (at) => (Math.round(at * devicePixelRatio) - at * devicePixelRatio) / devicePixelRatio
  place(dx + off(shown.left), dy + off(shown.top))
  grid_follow()
}

// The page's grid in the opening continues the board's: the recording draws a line 2 pixels wide
// centred on every 48th of its pixels, counted from its top left corner, in this ink on this
// paper. Where each line falls is said by the gradient's stops, which a box's place is not.
const intro_grid = $('.intro-grid')
const grid_ink = [228, 229, 223]
const grid_paper = [251, 250, 246]
function grid_follow() {
  const box = video.getBoundingClientRect()
  const cell = (box.width * 48) / recording_px
  // Shown smaller, the recording's lines are spread over two device pixels and as much lighter:
  // so are these. Thinner than a pixel, a gradient's lines would come and go.
  const width = Math.max(cell / 24, 2 / devicePixelRatio)
  const share = cell / 24 / width
  const ink = `rgb(${grid_ink.map((c, n) => Math.round(grid_paper[n] + (c - grid_paper[n]) * share)).join(' ')})`
  const lines = (to, edge) => {
    const a = (((edge - width / 2) % cell) + cell) % cell
    const b = a + width
    const stops = b <= cell
      ? `transparent 0 ${a}px, ${ink} ${a}px ${b}px, transparent ${b}px ${cell}px`
      : `${ink} 0 ${b - cell}px, transparent ${b - cell}px ${a}px, ${ink} ${a}px ${cell}px`
    return `repeating-linear-gradient(${to}, ${stops})`
  }
  intro_grid.style.backgroundImage = `${lines('to right', box.left)}, ${lines('to bottom', box.top)}`
}

function run_cues() {
  if (phase !== 'playing') return
  const t = video.currentTime
  while (next_cue < cues.length && cues[next_cue].at <= t + 0.03) {
    if (sound.ready()) cues[next_cue].run()
    next_cue += 1
  }
  requestAnimationFrame(run_cues)
}

function start() {
  if (phase !== 'ready') return
  sound.wake(true)
  phase = 'playing'
  play_button.classList.add('gone')
  video.currentTime = 0
  video.play().then(() => requestAnimationFrame(run_cues), () => land(true))
}

function show_last_frame() {
  video.pause()
  video.poster = 'media/opening-last.webp'
  const seek = () => { video.currentTime = Math.max(0, video.duration - 0.04) }
  if (video.readyState >= 1) seek()
  else video.addEventListener('loadedmetadata', seek, { once: true })
}

function land(skip = false) {
  if (phase === 'landing' || phase === 'landed') return
  phase = 'landing'
  play_button.classList.add('gone')
  play_button.tabIndex = -1
  if (skip) show_last_frame()

  const hero = $$('[data-hero]')
  hero.forEach((part, n) => part.style.setProperty('--d', `${180 + n * 85}ms`))
  html.style.setProperty('--ring-d', `${180 + hero.length * 85 + 120}ms`)

  sheet.style.transform = ''
  html.classList.remove('locked')
  document.body.classList.replace('intro', 'landed')

  if (reduce) return landed()

  sheet.animate([{ transform: intro_transform }, { transform: 'translate(0px, 0px) scale(1) rotate(-1.6deg)' }], {
    duration: springs.sheet.ms,
    easing: springs.sheet.easing,
  }).finished.then(landed)

  if (sound.ready()) {
    voices.whoosh(0, 0.6)
    voices.thup(springs.sheet.ms * 0.0005 + 0.06)
    voices.rip(springs.sheet.ms * 0.0005 + 0.12)
    $$('.word').forEach((word, n) => voices.pop(scale[n + 1] * 0.75, 0.2 + (hero.indexOf(word) * 85) / 1000))
    const ring_at = (180 + hero.length * 85 + 120) / 1000
    voices.whistle(420, 980, 0.62, ring_at)
    voices.scribble(0.7, ring_at, 0.05)
    voices.bloops(ring_at + 0.2)
  }
}

function landed() {
  phase = 'landed'
  unfurl()
}

addEventListener('resize', () => { if (phase === 'ready' || phase === 'playing') place_intro() })
play_button.addEventListener('click', start)
video.addEventListener('ended', () => land())
const skip_now = () => { if (phase === 'ready' || phase === 'playing') land(phase === 'ready' || video.currentTime < timing.duration - 0.15) }
addEventListener('wheel', skip_now, { passive: true })
addEventListener('touchmove', skip_now, { passive: true })
addEventListener('keydown', (event) => {
  if (phase === 'ready' && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); start() }
  else if (['Escape', 'ArrowDown', 'PageDown', ' ', 'End'].includes(event.key)) skip_now()
})

// The rest of the page: each part unfolds as it comes in, and a pencil line draws down the margin.
function split_letters(title) {
  const text = title.textContent
  title.setAttribute('aria-label', text)
  title.textContent = ''
  // Each word is kept whole, so a narrow screen breaks the title between words.
  let n = 0
  text.split(' ').forEach((part, index) => {
    if (index > 0) title.append(' ')
    const word = document.createElement('span')
    word.className = 'whole'
    word.setAttribute('aria-hidden', 'true')
    for (const character of part) {
      const span = document.createElement('span')
      span.className = 'ch'
      span.style.setProperty('--i', n++)
      span.textContent = character
      word.append(span)
    }
    title.append(word)
  })
}
split_letters($('.start__title'))

function unfurl() {
  const seen = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const part = entry.target
      seen.unobserve(part)
      part.classList.add('in')
      if (part.dataset.sound) play(part.dataset.sound, (parseFloat(part.style.getPropertyValue('--d')) || 0) / 1000)
    }
  }, { rootMargin: '0px 0px -12% 0px', threshold: 0.1 })
  $$('[data-in]').forEach((part) => seen.observe(part))
  stories.watch()
  lives.watch()
  if (!reduce) thread.build()
}

const thread = {
  svg: $('#thread'),
  path: $('#thread-path'),
  pencil: $('#pencil'),
  points: [],
  total: 0,
  scratch: null,
  last_y: 0,
  last_t: 0,
  queued: false,

  build() {
    if (innerWidth <= 1100) { this.points = []; return }
    const page = $('.page').getBoundingClientRect()
    const x0 = page.left + scrollX + 30
    const document_y = (selector, offset = 0) => $(selector).getBoundingClientRect().top + scrollY + offset
    const y0 = document_y('.how', 8)
    const y1 = document_y('.start', 60)
    const loops = [document_y('.works', 20), document_y('.cards--two', 0), document_y('.agents', 30)]
    const wave = (y) => x0 + 9 * Math.sin((y - y0) / 64) + 3.5 * Math.sin((y - y0) / 21)
    const points = []
    let push = 0
    for (let y = y0; y <= y1; y += 6) {
      points.push({ x: wave(y), y, at: y + push })
      if (loops.length && y >= loops[0]) {
        // A curl: down, out to the right, up and over, and back on its way.
        loops.shift()
        const r = 15
        const cx = wave(y) + r
        for (let n = 1; n <= 36; n++) {
          const angle = Math.PI - (n / 36) * 2 * Math.PI
          push += 2
          points.push({ x: cx + r * Math.cos(angle), y: y + r * Math.sin(angle), at: y + push })
        }
      }
    }
    let length = 0
    points.forEach((point, n) => {
      if (n) length += Math.hypot(point.x - points[n - 1].x, point.y - points[n - 1].y)
      point.length = length
    })
    this.points = points
    this.total = length
    this.svg.style.height = '0px'
    this.svg.style.height = document.documentElement.scrollHeight + 'px'
    this.path.setAttribute('d', 'M' + points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L'))
    this.update()
  },

  update() {
    this.queued = false
    if (!this.points.length) return
    const target = scrollY + innerHeight * 0.66
    const points = this.points
    let lo = 0
    let hi = points.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (points[mid].at <= target) lo = mid
      else hi = mid - 1
    }
    const point = points[lo]
    const drawn = target < points[0].at ? 0 : point.length / this.total
    this.path.style.strokeDashoffset = String(1 - drawn)
    const before = points[Math.max(0, lo - 2)]
    const angle = (Math.atan2(point.y - before.y, point.x - before.x) * 180) / Math.PI - 90
    this.pencil.setAttribute('transform', `translate(${point.x.toFixed(1)} ${point.y.toFixed(1)}) rotate(${(lo ? angle : 0).toFixed(1)})`)
    this.pencil.classList.toggle('on', drawn > 0 && drawn < 1)
    this.scratch_with(drawn > 0 && drawn < 1)
  },

  // While the line is drawing, scrolling scratches like a pencil, louder the faster it goes.
  scratch_with(drawing) {
    if (!sound.ready()) return
    const context = sound.context
    if (!this.scratch) {
      const source = context.createBufferSource()
      source.buffer = sound.noise
      source.loop = true
      const filter = context.createBiquadFilter()
      filter.type = 'bandpass'
      filter.frequency.value = 3400
      filter.Q.value = 0.9
      const level = context.createGain()
      level.gain.value = 0
      source.connect(filter)
      filter.connect(level)
      level.connect(sound.out)
      source.start()
      this.scratch = level
    }
    const now = performance.now()
    const speed = Math.abs(scrollY - this.last_y) / Math.max(16, now - this.last_t)
    this.last_y = scrollY
    this.last_t = now
    const level = drawing ? Math.min(0.045, speed * 0.02) : 0
    this.scratch.gain.setTargetAtTime(level, context.currentTime, 0.03)
    clearTimeout(this.quiet)
    this.quiet = setTimeout(() => this.scratch.gain.setTargetAtTime(0, context.currentTime, 0.08), 90)
  },
}

addEventListener('scroll', () => {
  if (phase !== 'landed' || thread.queued) return
  thread.queued = true
  requestAnimationFrame(() => thread.update())
}, { passive: true })

let rebuild = 0
addEventListener('resize', () => {
  if (phase !== 'landed') return
  clearTimeout(rebuild)
  rebuild = setTimeout(() => thread.build(), 160)
})
addEventListener('load', () => { if (phase === 'landed') thread.build() })

// Small things: copy the command, a tick on hover, the sound switch.
$$('[data-copy]').forEach((button) => button.addEventListener('click', async () => {
  sound.wake()
  try { await navigator.clipboard.writeText(button.dataset.copy) } catch { return }
  const note = $('.copied', button)
  note.textContent = 'copied!'
  note.classList.remove('show')
  void note.offsetWidth
  note.classList.add('show')
  if (sound.ready()) voices.bloops()
}))
$$('.button').forEach((button) => button.addEventListener('pointerenter', () => { if (sound.ready()) voices.tick() }))
// A press anywhere lets sound start: a mouse's as it goes down, a finger's as it lifts.
for (const name of ['pointerdown', 'pointerup']) addEventListener(name, () => sound.wake())

const mute = $('#mute')
mute.addEventListener('click', () => {
  const on = mute.getAttribute('aria-pressed') !== 'true'
  sound.wake(on)
  sound.set(on)
  mute.setAttribute('aria-pressed', String(on))
  if (on && sound.ready()) voices.pop(880)
})

// Stories: each card plays its own recording while it is on screen, and opens into a large view that
// carries on from the same moment, at the recording's full size. A live board's card plays its
// recording by the same rule.
const viewer = $('#viewer')
const viewer_frame = $('#viewer-frame')
const viewer_screen = $('#viewer-screen')
const viewer_video = $('#viewer-video')
const viewer_still = $('#viewer-still')
const viewer_line = $('#viewer-line')
const flight = CSS.supports('animation-timing-function', 'linear(0, 1)')
  ? spring({ stiffness: 170, damping: 18 })
  : { easing: 'cubic-bezier(.22, 1.2, .36, 1)', ms: 760 }

const stories = {
  open: null,
  visible: new Set(),

  watch() {
    if (reduce) return
    const seen = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) this.visible.add(entry.target)
        else this.visible.delete(entry.target)
        this.sync(entry.target)
      }
    }, { threshold: 0.35 })
    $$('.story video, .live__loop').forEach((video) => seen.observe(video))
  },

  sync(video) {
    const wanted = this.visible.has(video) && !this.open && !lives.open
    if (wanted && video.paused) video.play().catch(() => {})
    if (!wanted && !video.paused) video.pause()
  },

  sync_all() {
    $$('.story video, .live__loop').forEach((video) => this.sync(video))
  },
}

const story_crop = (button) => (button.dataset.crop ?? '0 0 1 1').split(' ').map(Number)
const story_offset = (button) => parseFloat(button.dataset.offset ?? '0')

// The transform that puts the view's screen (or the part of it the card shows) over the card.
function over_card(card_box, button) {
  const [x, y, w, h] = story_crop(button)
  const frame = viewer_frame.getBoundingClientRect()
  const screen = viewer_screen.getBoundingClientRect()
  const part = { left: screen.left + screen.width * x, top: screen.top + screen.height * y, width: screen.width * w }
  const size = card_box.width / part.width
  const dx = card_box.left - frame.left - size * (part.left - frame.left)
  const dy = card_box.top - frame.top - size * (part.top - frame.top)
  const turn = getComputedStyle(button.closest('figure')).getPropertyValue('--r').trim() || (button.closest('.plant') ? '-2.5deg' : '0deg')
  return `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${size.toFixed(4)}) rotate(${turn})`
}

const settled = (video, event, ms) => new Promise((done) => {
  const timer = setTimeout(done, ms)
  video.addEventListener(event, () => { clearTimeout(timer); done() }, { once: true })
})

async function open_story(button) {
  if (stories.open || viewer.open) return
  stories.open = button
  stories.sync_all()
  const card_video = $('video', button)
  const figure = button.closest('figure')
  const name = button.dataset.story
  const [x, y, w, h] = story_crop(button)
  $('#viewer-title').textContent = $('.card__title', figure)?.textContent ?? $('h2', figure.closest('section'))?.textContent ?? ''
  $('#viewer-text').textContent = $('.card__text', figure)?.textContent ?? ''

  // The card's own frame stays on top until the full recording has reached the same moment.
  if (card_video.readyState >= 2) {
    viewer_still.width = card_video.videoWidth
    viewer_still.height = card_video.videoHeight
    viewer_still.getContext('2d').drawImage(card_video, 0, 0)
    Object.assign(viewer_still.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` })
    viewer_still.classList.remove('gone')
  } else {
    viewer_still.classList.add('gone')
  }
  if (viewer_video.dataset.story !== name) {
    viewer_video.dataset.story = name
    viewer_video.poster = `media/stories/${name}.webp`
    viewer_video.src = `media/stories/${name}.mp4`
    viewer_video.preload = 'auto'
  }
  viewer_line.style.strokeDashoffset = '1'
  const at = card_video.currentTime + story_offset(button)
  const card_box = card_video.getBoundingClientRect()

  viewer.classList.add('flying')
  viewer.showModal()
  html.classList.add('locked')
  button.classList.add('away')
  const cropped = w < 1 || h < 1
  viewer_frame.animate([
    { transform: over_card(card_box, button), opacity: cropped ? 0.3 : 1 },
    { opacity: 1, offset: 0.3 },
    { transform: 'translate(0px, 0px) scale(1) rotate(0deg)', opacity: 1 },
  ], { duration: reduce ? 0 : flight.ms, easing: flight.easing })
  setTimeout(() => viewer.classList.remove('flying'), reduce ? 0 : flight.ms * 0.45)
  if (sound.ready()) { voices.fwip(); voices.pop(660, 0.16) }
  requestAnimationFrame(follow)

  if (viewer_video.readyState < 1) await settled(viewer_video, 'loadedmetadata', 4000)
  if (stories.open !== button) return
  viewer_video.currentTime = viewer_video.duration ? at % viewer_video.duration : 0
  await settled(viewer_video, 'seeked', 800)
  if (stories.open !== button) return
  viewer_video.addEventListener('playing', () => viewer_still.classList.add('gone'), { once: true })
  viewer_video.play().catch(() => viewer_still.classList.add('gone'))
}

function follow() {
  if (!viewer.open) return
  if (viewer_video.duration) viewer_line.style.strokeDashoffset = String(1 - viewer_video.currentTime / viewer_video.duration)
  requestAnimationFrame(follow)
}

async function close_story() {
  const button = stories.open
  if (!button || viewer.classList.contains('closing')) return
  viewer.classList.add('closing', 'flying')
  const card_video = $('video', button)
  // The card carries on from where the large view was.
  if (card_video.duration) card_video.currentTime = Math.max(0, viewer_video.currentTime - story_offset(button)) % card_video.duration
  const [, , w, h] = story_crop(button)
  const cropped = w < 1 || h < 1
  if (sound.ready()) { voices.pop(560); voices.thup(0.22, 0.14) }
  await viewer_frame.animate([
    { transform: 'translate(0px, 0px) scale(1) rotate(0deg)', opacity: 1 },
    { opacity: 1, offset: 0.6 },
    { transform: over_card(card_video.getBoundingClientRect(), button), opacity: cropped ? 0 : 1 },
  ], { duration: reduce ? 0 : 440, easing: 'cubic-bezier(.5, 0, .2, 1)', fill: 'forwards' }).finished
  button.classList.remove('away')
  viewer_video.pause()
  viewer.close()
  viewer.classList.remove('closing', 'flying')
  viewer_frame.getAnimations().forEach((animation) => animation.cancel())
  html.classList.remove('locked')
  stories.open = null
  stories.sync_all()
}

$$('.story').forEach((button) => {
  button.addEventListener('click', () => { sound.wake(); open_story(button) })
  button.addEventListener('pointerenter', () => { if (sound.ready()) voices.tick() })
})
$('#viewer-again').addEventListener('click', () => {
  viewer_video.currentTime = 0
  viewer_video.play().catch(() => {})
  if (sound.ready()) voices.pop(880)
})
viewer.addEventListener('cancel', (event) => { event.preventDefault(); close_story() })
// A tap anywhere but the recording and its button closes it.
viewer.addEventListener('click', (event) => { if (!event.target.closest('.viewer__frame, button')) close_story() })

// Live boards: each card plays a recording of its board being played with. The real board
// (`demo.html`) is fetched when a pointer first comes to the card, or when it is opened. A click
// opens the card larger, in the top layer, and the board comes in over the recording once it is
// ready; closed, the card plays its recording again, and the board opens next time as it was left.
// One board is kept at a time: each is a whole editor on this page's own thread, and a phone has
// graphics memory for few.
const lives = {
  open: null,

  watch() {
    const sized = new ResizeObserver((entries) => {
      for (const entry of entries) if (!entry.target.closest('.live.flying')) live_fit(entry.target)
    })
    $$('.live').forEach((live) => sized.observe($('.live__box', live)))
  },

  // The board wanted is fetched, and any other let go. An open board is never let go.
  want(live) {
    if (this.open && this.open !== live) return
    $$('.live').forEach((other) => { if (other !== live) live_drop(other) })
    const frame = $('.live__screen', live)
    if (!frame.getAttribute('src')) frame.src = frame.dataset.src
  },
}

// A frame of the same kind, with no board in it: removing `src` would leave the board loaded.
function live_drop(live) {
  const frame = $('.live__screen', live)
  if (!frame.getAttribute('src')) return
  const empty = frame.cloneNode(false)
  empty.removeAttribute('src')
  frame.replaceWith(empty)
  live.classList.remove('ready')
}

// The board is laid out at its open size (site.css), so open it is shown at 1, and on its card,
// where it is hidden, it is scaled down to the card.
function live_fit(box) {
  box.style.setProperty('--s', (box.clientWidth / $('.live__screen', box).offsetWidth).toFixed(5))
}
const live_of = (source) => $$('.live').find((live) => $('.live__screen', live).contentWindow === source) ?? null

// The transform that puts the open frame back over its card, turned as the card is.
function live_over_card(live, card) {
  const frame = $('.live__frame', live).getBoundingClientRect()
  const size = card.width / frame.width
  const dx = card.left + card.width / 2 - (frame.left + frame.width / 2)
  const dy = card.top + card.height / 2 - (frame.top + frame.height / 2)
  const turn = getComputedStyle(live.closest('figure')).getPropertyValue('--r').trim() || '0deg'
  return `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${size.toFixed(4)}) rotate(${turn})`
}

// Where the card's own frame is, unturned: its middle, and its width before the turn.
function live_card_box(live) {
  const view = $('.live__view', live)
  const box = view.getBoundingClientRect()
  const width = view.offsetWidth, height = view.offsetHeight
  return { left: box.left + box.width / 2 - width / 2, top: box.top + box.height / 2 - height / 2, width, height }
}

function live_open(live) {
  if (lives.open || stories.open) return
  const figure = live.closest('figure')
  const card = live_card_box(live)
  const view = $('.live__view', live)
  $('.live__title', live).textContent = $('.card__title', figure).textContent
  $('.live__text', live).textContent = $('.card__text', figure)?.textContent ?? ''
  lives.open = live
  lives.want(live)
  stories.sync_all()
  live.classList.add('open', 'flying')
  view.showPopover()
  html.classList.add('locked')
  const box = $('.live__box', live)
  live_fit(box)
  $('.live__frame', live).animate([
    { transform: live_over_card(live, card) },
    { transform: 'translate(0px, 0px) scale(1) rotate(0deg)' },
  ], { duration: reduce ? 0 : flight.ms, easing: flight.easing })
  setTimeout(() => live.classList.remove('flying'), reduce ? 0 : flight.ms * 0.45)
  if (sound.ready()) { voices.fwip(); voices.pop(660, 0.16) }
  view.focus({ preventScroll: true })
}

async function live_close() {
  const live = lives.open
  if (!live || live.classList.contains('closing')) return
  live.classList.add('closing', 'flying')
  const view = $('.live__view', live)
  if (sound.ready()) { voices.pop(560); voices.thup(0.22, 0.14) }
  // Where the card is now, measured as it lies in the page.
  const rest = $('.live', live.closest('figure'))
  const card = (() => {
    const box = rest.getBoundingClientRect(), pad = parseFloat(getComputedStyle(rest).getPropertyValue('--pad')) || 8
    const width = rest.offsetWidth - 2 * pad, height = width * 820 / 1180
    return { left: box.left + box.width / 2 - width / 2, top: box.top + box.height / 2 - height / 2, width, height }
  })()
  await $('.live__frame', live).animate([
    { transform: 'translate(0px, 0px) scale(1) rotate(0deg)' },
    { transform: live_over_card(live, card) },
  ], { duration: reduce ? 0 : 440, easing: 'cubic-bezier(.5, 0, .2, 1)', fill: 'forwards' }).finished
  view.hidePopover()
  live.classList.remove('open', 'closing', 'flying')
  $('.live__frame', live).getAnimations().forEach((animation) => animation.cancel())
  live_fit($('.live__box', live))
  html.classList.remove('locked')
  lives.open = null
  stories.sync_all()
  $('.live__hit', live).focus({ preventScroll: true })
}

$$('.live').forEach((live) => {
  const hit = $('.live__hit', live)
  hit.addEventListener('click', () => { sound.wake(); live_open(live) })
  hit.addEventListener('pointerenter', () => { lives.want(live); if (sound.ready()) voices.tick() })
  hit.addEventListener('focus', () => lives.want(live))
  // A tap anywhere but the board closes it.
  $('.live__view', live).addEventListener('click', (event) => { if (!event.target.closest('.live__frame')) live_close() })
})
addEventListener('keydown', (event) => { if (event.key === 'Escape' && lives.open) live_close() })

// What a board says: that it is ready, or that Escape was pressed in it.
addEventListener('message', (event) => {
  const live = live_of(event.source)
  const said = event.data
  if (live === null || said?.source !== 'tldraw-sync.demo') return
  if (said.kind === 'ready') live.classList.add('ready')
  if (said.kind === 'escape' && lives.open === live) live_close()
})

// Begin.
history.scrollRestoration = 'manual'
scrollTo({ top: 0, behavior: 'instant' })
if (reduce) {
  land(true)
} else {
  html.classList.add('locked')
  place_intro()
}
