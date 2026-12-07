// Each part comes in as it reaches the screen, with a small sound once the page may play one;
// a pencil line draws down the margin as you scroll; the strip is swiped through, or stepped with
// Back and Next; the recordings play while on screen, and a tap on a tile grows its board to play.
const $ = (selector, root = document) => root.querySelector(selector)
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)]
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
document.documentElement.classList.add('js')

// Sounds, made in the browser. A browser lets a page play sound only after a press.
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
  if (vibrato) {
    const wobble = context.createOscillator()
    const depth = context.createGain()
    wobble.frequency.value = 6
    depth.gain.value = vibrato
    wobble.connect(depth)
    depth.connect(oscillator.frequency)
    wobble.start(t)
    wobble.stop(t + dur + 0.05)
  }
  const level = context.createGain()
  level.gain.setValueAtTime(0.0001, t)
  level.gain.linearRampToValueAtTime(gain, t + attack)
  if (hold) level.gain.setValueAtTime(gain, t + dur * 0.7)
  level.gain.exponentialRampToValueAtTime(0.0001, t + dur)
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
    // A pencil's scratch: the level jitters along the stroke.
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

const scale = [523.25, 587.33, 659.25, 783.99, 880, 1046.5]
let step = 0
const next_note = () => scale[step++ % scale.length]

const voices = {
  tok: (f, at = 0) => { tone(f, { at, dur: 0.24, gain: 0.2 }); tone(f * 4.01, { at, dur: 0.05, gain: 0.03 }) },
  scribble: (dur, at = 0, gain = 0.07) => hiss({ at, dur, frequency: 3300, q: 0.9, gain, grain: true }),
  whistle: (from, to, dur, at = 0) => tone(from, { at, dur, to, glide: dur * 0.92, gain: 0.07, attack: 0.05, hold: true, vibrato: from * 0.025 }),
  plink: (f, at = 0) => { tone(f, { at, dur: 0.55, gain: 0.11 }); tone(f * 2, { at, dur: 0.22, gain: 0.035 }) },
  pop: (f = 700, at = 0) => tone(f, { at, dur: 0.12, gain: 0.17, to: f * 1.9, glide: 0.07 }),
  thup: (at = 0, gain = 0.32) => { tone(170, { at, dur: 0.2, gain, to: 58, glide: 0.15 }); hiss({ at, dur: 0.06, frequency: 900, q: 0.5, gain: 0.07, type: 'lowpass' }) },
  fwip: (at = 0) => hiss({ at, dur: 0.14, frequency: 1300, to: 500, q: 1.4, gain: 0.07 }),
  tada: (at = 0) => [523.25, 659.25, 783.99, 1046.5].forEach((f, n) => voices.plink(f, at + n * 0.08)),
  sprout: (at = 0) => [440, 554.37, 659.25, 880, 1108.73].forEach((f, n) => voices.pop(f, at + n * 0.065)),
  bloops: (at = 0) => { voices.pop(520, at); voices.pop(780, at + 0.13) },
  tick: () => tone(1750, { dur: 0.035, gain: 0.03 }),
}

// What each part plays as it comes in, delayed to match its own animation.
const cues_for = {
  pop: (at) => voices.pop(next_note(), at),
  draw: (at) => { voices.tok(next_note(), at + 0.12); voices.scribble(0.55, at + 0.3, 0.05) },
  land: (at) => { voices.fwip(at); voices.thup(at + 0.2, 0.2) },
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
for (const name of ['pointerdown', 'pointerup']) addEventListener(name, () => sound.wake())

// The closing title comes in a letter at a time; each word is kept whole, so a narrow screen
// breaks it between words, or after a hyphen.
function split_letters(title) {
  const text = title.textContent
  title.setAttribute('aria-label', text)
  title.textContent = ''
  let n = 0
  text.split(' ').forEach((part, index) => {
    if (index > 0) title.append(' ')
    part.replace(/-/g, '-\n').split('\n').forEach((piece, at) => {
      if (at > 0) title.append(document.createElement('wbr'))
      const word = document.createElement('span')
      word.className = 'whole'
      word.setAttribute('aria-hidden', 'true')
      for (const character of piece) {
        const span = document.createElement('span')
        span.className = 'ch'
        span.style.setProperty('--i', n++)
        span.textContent = character
        word.append(span)
      }
      title.append(word)
    })
  })
}
split_letters($('.bye__title'))

// Each part comes in as it reaches the screen.
const seen = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue
    const part = entry.target
    seen.unobserve(part)
    part.classList.add('in')
    if (part.dataset.sound) play(part.dataset.sound, (parseFloat(part.style.getPropertyValue('--d')) || 0) / 1000)
  }
}, { rootMargin: '0px 0px -10% 0px', threshold: 0.15 })
$$('[data-in]').forEach((part) => seen.observe(part))

// A pencil line draws down the left margin as the page scrolls, curling once at each section.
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
    if (innerWidth <= 1100 || reduce) { this.points = []; return }
    const left = $('.hello').getBoundingClientRect().left + parseFloat(getComputedStyle($('.hello')).paddingLeft)
    const x0 = left + scrollX - 40
    const document_y = (selector, offset = 0) => $(selector).getBoundingClientRect().top + scrollY + offset
    const y0 = document_y('.strip', 30)
    const y1 = document_y('.bye', 40)
    const loops = [document_y('.asks', 40), document_y('.crew', 40)]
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
  if (thread.queued) return
  thread.queued = true
  requestAnimationFrame(() => thread.update())
}, { passive: true })
let rebuild = 0
addEventListener('resize', () => {
  clearTimeout(rebuild)
  rebuild = setTimeout(() => thread.build(), 160)
})
addEventListener('load', () => thread.build())
thread.build()

// Back and Next go a frame at a time; each new frame makes a small paper sound.
const track = $('#track')
const panels = $$('.panel', track)
const back = $('#back')
const next = $('#next')
const start_of = (panel) => panel.offsetLeft - parseFloat(getComputedStyle(track).paddingLeft)
function at_panel() {
  const x = track.scrollLeft
  let index = 0
  panels.forEach((panel, n) => { if (start_of(panel) <= x + 8) index = n })
  return index
}
// A press while the strip still slides goes on from the frame it is sliding to, so quick presses
// each move a frame. Snapping waits while the buttons slide it, since WebKit snaps a slide cut short
// back to the nearest frame; the frame is kept a second after the last press, as a slide can go
// that long without a scroll event in WebKit, and is let go once a finger or a wheel moves the strip.
let heading = null
let settle = 0
function settled() {
  heading = null
  track.style.scrollSnapType = ''
}
function go(by) {
  heading = Math.max(0, Math.min(panels.length - 1, (heading ?? at_panel()) + by))
  clearTimeout(settle)
  settle = setTimeout(settled, 1000)
  track.style.scrollSnapType = 'none'
  track.scrollTo({ left: start_of(panels[heading]), behavior: reduce ? 'auto' : 'smooth' })
}
for (const name of ['pointerdown', 'wheel']) track.addEventListener(name, () => { clearTimeout(settle); settled() }, { passive: true })
back.addEventListener('click', () => go(-1))
next.addEventListener('click', () => go(1))
let shown = 0
function strip_state() {
  back.disabled = track.scrollLeft < 4
  next.disabled = track.scrollLeft >= track.scrollWidth - track.clientWidth - 4
  const index = at_panel()
  if (index !== shown) {
    shown = index
    if (sound.ready()) voices.fwip()
  }
}
track.addEventListener('scroll', () => requestAnimationFrame(strip_state), { passive: true })
track.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowRight') { event.preventDefault(); go(1) }
  if (event.key === 'ArrowLeft') { event.preventDefault(); go(-1) }
})
addEventListener('resize', strip_state)
strip_state()

// The recordings play while they are on screen.
const playing = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    const video = entry.target
    if (entry.isIntersecting && !reduce && !board.open) video.play().catch(() => {})
    else video.pause()
  }
}, { threshold: 0.35 })
const recordings = $$('.tile video, .crew video, .pocket video')
recordings.forEach((video) => playing.observe(video))

// A tap on a tile grows its board out of it, over the page; a tap outside, or Escape, shrinks it
// back. One board is kept, laid out at the size it is shown: drawn at the iPad's size and scaled
// down, a board held hundreds of megabytes of a phone's graphics memory, and each one kept loaded
// added more.
const board = $('#board')
const screen = $('.board__screen', board)
const board_paper = $('.board__paper', board)
let board_tile = null
function board_grow(reverse) {
  const from = board_tile.getBoundingClientRect()
  const to = board_paper.getBoundingClientRect()
  const tile = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`
  const frames = [{ transform: tile }, { transform: 'none' }]
  return board_paper.animate(reverse ? frames.reverse() : frames, {
    duration: reduce ? 0 : reverse ? 380 : 520,
    easing: reverse ? 'cubic-bezier(.45, 0, .55, 1)' : 'cubic-bezier(.32, .72, 0, 1)',
  }).finished
}
function board_open(button) {
  const name = button.dataset.board
  if (screen.dataset.board !== name) {
    screen.dataset.board = name
    board.classList.remove('ready')
    $('.board__box', board).style.backgroundImage = `url(media/boards/${name}.webp)`
    screen.src = `demo.html?board=${name}`
  }
  board_tile = button.closest('.paper')
  recordings.forEach((video) => video.pause())
  board.showModal()
  board_grow(false)
  sound.wake()
  if (sound.ready()) voices.fwip()
}
async function board_shrink() {
  if (!board.open || board.classList.contains('closing')) return
  board.classList.add('closing')
  if (sound.ready()) voices.fwip()
  await board_grow(true).catch(() => {})
  board.close()
  board.classList.remove('closing')
}
$$('.tile__open').forEach((button) => button.addEventListener('click', () => board_open(button)))
board.addEventListener('click', (event) => {
  const box = board_paper.getBoundingClientRect()
  const outside = event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom
  if (outside) board_shrink()
})
board.addEventListener('cancel', (event) => {
  event.preventDefault()
  board_shrink()
})
board.addEventListener('close', () => recordings.forEach((video) => { playing.unobserve(video); playing.observe(video) }))
addEventListener('message', (event) => {
  const said = event.data
  if (event.source !== screen.contentWindow || said?.source !== 'tldraw-sync.demo') return
  if (said.kind === 'ready') board.classList.add('ready')
  if (said.kind === 'escape') board_shrink()
})

// The cast plays only on screen, and each one answers a tap in its own voice.
const cast = $('#cast')
new IntersectionObserver(([entry]) => cast.classList.toggle('off', !entry.isIntersecting)).observe(cast)
const cast_voices = {
  pad: () => { voices.tok(660); voices.scribble(0.4, 0.05) },
  plant: () => voices.sprout(),
  bird: () => { voices.whistle(1500, 2300, 0.12); voices.whistle(1700, 2600, 0.12, 0.15) },
  cat: () => { voices.whistle(760, 1180, 0.16); voices.whistle(1180, 820, 0.24, 0.15) },
  person: () => voices.tada(),
}
function poke(who) {
  who.classList.remove('poke')
  void who.getBoundingClientRect()
  who.classList.add('poke')
  sound.wake(true)
  if (sound.ready()) cast_voices[who.dataset.voice]?.()
}
$$('.cast__who', cast).forEach((who) => {
  who.addEventListener('pointerdown', () => poke(who))
  who.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    poke(who)
  })
  who.addEventListener('animationend', (event) => { if (event.animationName === 'cast-poke') who.classList.remove('poke') })
})

// Small things: copy the command, a tick on hover, the sound switch.
$$('[data-copy]').forEach((button) => button.addEventListener('click', async () => {
  sound.wake()
  try { await navigator.clipboard.writeText(button.dataset.copy) } catch { return }
  const copied = $('.copied', button)
  copied.textContent = 'copied!'
  copied.classList.remove('show')
  void copied.offsetWidth
  copied.classList.add('show')
  button.classList.add('done')
  clearTimeout(button.done_timer)
  button.done_timer = setTimeout(() => button.classList.remove('done'), 1300)
  if (sound.ready()) voices.bloops()
}))
$$('.button, .round').forEach((button) => button.addEventListener('pointerenter', () => { if (sound.ready()) voices.tick() }))
const mute = $('#mute')
mute.addEventListener('click', () => {
  const on = mute.getAttribute('aria-pressed') !== 'true'
  sound.wake(on)
  sound.set(on)
  mute.setAttribute('aria-pressed', String(on))
  if (on && sound.ready()) voices.pop(880)
})
