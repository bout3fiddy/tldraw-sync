// Each part comes in as it reaches the screen; the page sounds only when pressed, and quietly; the
// film loops on the board in the opening, silent, and plays whole, with its sound, when pressed;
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
  on: true,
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
    }
    if (this.context.state !== 'running') this.context.resume()
  },
  ready() {
    return this.on && this.context && this.context.state === 'running'
  },
  // Plays a voice for a press. On the iPad the sound wakes only on a press and not at once, so the
  // voice waits for it, and is dropped if it comes too late to belong to the press.
  say(voice) {
    if (!this.on || !this.context) return
    if (this.context.state === 'running') { voice(); return }
    const asked = performance.now()
    this.context.resume().then(() => { if (this.ready() && performance.now() - asked < 600) voice() }).catch(() => {})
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

const voices = {
  whistle: (from, to, dur, at = 0) => tone(from, { at, dur, to, glide: dur * 0.92, gain: 0.07, attack: 0.05, hold: true, vibrato: from * 0.025 }),
  plink: (f, at = 0) => { tone(f, { at, dur: 0.55, gain: 0.11 }); tone(f * 2, { at, dur: 0.22, gain: 0.035 }) },
  pop: (f = 700, at = 0) => tone(f, { at, dur: 0.12, gain: 0.17, to: f * 1.9, glide: 0.07 }),
  tada: (at = 0) => [523.25, 659.25, 783.99, 1046.5].forEach((f, n) => voices.plink(f, at + n * 0.08)),
  sprout: (at = 0) => [440, 554.37, 659.25, 880, 1108.73].forEach((f, n) => voices.pop(f, at + n * 0.065)),
  bloops: (at = 0) => { voices.pop(520, at); voices.pop(780, at + 0.13) },
}

for (const name of ['pointerdown', 'pointerup', 'touchend', 'click']) addEventListener(name, () => sound.wake(), { passive: true })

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

// The opening title keeps to the screen. Its words are never broken, and at its least size each
// fits a phone 320 wide in the page's own font; in a wider font, where the page's own has not
// come, a word and its ring could run past the edge and widen the whole page. So the widest is
// measured, and the title set smaller by as much as it runs over. The ring is sized in the
// title's own letters, so all of it scales with the one size.
const hello = $('#hello-title')
function hello_fit() {
  hello.style.removeProperty('--title')
  const size = parseFloat(getComputedStyle(hello).fontSize)
  const section = getComputedStyle(hello.parentElement)
  const room = hello.parentElement.clientWidth - parseFloat(section.paddingLeft) - parseFloat(section.paddingRight)
  // The words are measured as laid out: they turn as they come in, the ring's box does not.
  const ring = $('.ring', hello)
  const words = $$(':scope > .word', hello).map((word) => word.offsetWidth)
  const wide = Math.max(...words, ring.offsetWidth)
  if (wide > room) hello.style.setProperty('--title', `${Math.floor(size * room / wide)}px`)
}
// Measured now, when the screen changes, and when the words do: as the styles and the page's
// own font come, which in WebKit is after this runs. A fit leaves the words as it found them
// or at the size it last set, so the watching settles; it waits a frame, since a browser calls
// sizes changed while it reports them a loop, and an error.
hello_fit()
addEventListener('resize', hello_fit)
const hello_words = new ResizeObserver(() => requestAnimationFrame(hello_fit))
$$('.word', hello).forEach((word) => hello_words.observe(word))

// Each part comes in as it reaches the screen.
const seen = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue
    const part = entry.target
    seen.unobserve(part)
    part.classList.add('in')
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

// Back and Next go a frame at a time.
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
function strip_state() {
  back.disabled = track.scrollLeft < 4
  next.disabled = track.scrollLeft >= track.scrollWidth - track.clientWidth - 4
}
track.addEventListener('scroll', () => requestAnimationFrame(strip_state), { passive: true })
track.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowRight') { event.preventDefault(); go(1) }
  if (event.key === 'ArrowLeft') { event.preventDefault(); go(-1) }
})
addEventListener('resize', strip_state)
strip_state()

// The recordings play while they are on screen, and the film's loop on the board while the whole
// film is not playing in its place.
const playing = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    const video = entry.target
    if (entry.isIntersecting && !reduce && !board.open && !video.closest('.easel.playing')) video.play().catch(() => {})
    else video.pause()
  }
}, { threshold: 0.35 })
const recordings = $$('.easel__loop, .tile video, .crew video, .pocket video')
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
}
async function board_shrink() {
  if (!board.open || board.classList.contains('closing')) return
  board.classList.add('closing')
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
  const voice = cast_voices[who.dataset.voice]
  if (voice) sound.say(voice)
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

// The board in the opening plays a short loop of the film, silent. Play puts the whole film in its
// place, from the start, with its sound and the browser's own controls; at its end the loop comes back.
const easel = $('.easel')
const easel_play = $('.easel__play', easel)
const loop = $('.easel__loop', easel)
const film = $('.easel__film', easel)
easel_play.addEventListener('click', () => {
  easel.classList.add('playing')
  loop.pause()
  film.hidden = false
  film.currentTime = 0
  film.play().catch(() => {})
  film.focus({ preventScroll: true })
})
film.addEventListener('ended', () => {
  easel.classList.remove('playing')
  film.hidden = true
  playing.unobserve(loop)
  playing.observe(loop)
  easel_play.focus({ preventScroll: true })
})

// Small things: copy the command, the sound switch.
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
  sound.say(voices.bloops)
}))
const mute = $('#mute')
mute.addEventListener('click', () => {
  const on = mute.getAttribute('aria-pressed') !== 'true'
  sound.wake(on)
  sound.set(on)
  mute.setAttribute('aria-pressed', String(on))
  if (on) sound.say(() => voices.pop(880))
})
