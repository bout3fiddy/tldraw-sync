// The documentation's few moving parts: the drawer of pages on a narrow screen, copying code,
// films that play while they are on screen, drawings drawn as they come into view, and a search
// over an index built with the pages, read once and kept by the browser. Every page reads
// without this file.
const results_max = 12
const still = matchMedia('(prefers-reduced-motion: reduce)')

const side = document.querySelector('.side')
const drawer = (open) => {
  document.body.classList.toggle('drawn', open)
  document.querySelector('.menu').setAttribute('aria-expanded', String(open))
}

document.querySelector('.menu').addEventListener('click', () => {
  drawer(!document.body.classList.contains('drawn'))
})
document.querySelector('.scrim').addEventListener('click', () => drawer(false))
side.addEventListener('click', (event) => {
  if (event.target.closest('a')) drawer(false)
})
matchMedia('(min-width: 1000px)').addEventListener('change', () => drawer(false))
document.querySelector('.tabs a[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })

// The list keeps its place from page to page of a section, as one list would (frame.ts reads it).
addEventListener('pagehide', () => {
  sessionStorage.setItem('docs-side', JSON.stringify({ tab: side.dataset.tab, top: side.scrollTop }))
})

async function copy(button) {
  const pre = button.closest('.code__well').querySelector('pre')
  try {
    await navigator.clipboard.writeText(pre.innerText.trimEnd())
  } catch {
    // Without https there is no clipboard to write: the words are selected to be copied.
    getSelection().selectAllChildren(pre)
    return
  }
  button.dataset.copied = ''
  button.setAttribute('aria-label', 'Copied')
  clearTimeout(button.timer)
  button.timer = setTimeout(() => {
    delete button.dataset.copied
    button.setAttribute('aria-label', 'Copy')
  }, 1600)
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('.code__copy')
  if (button) void copy(button)
})

// Films play muted while half of one is on screen, and stop when it goes. Where the reader asks
// for stillness they wait for a press, and a press plays or stops any of them.
const films = [...document.querySelectorAll('.shot video')]
const playing = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    const film = entry.target
    if (!entry.isIntersecting) film.pause()
    else if (!still.matches && !film.dataset.stopped) void film.play().catch(() => {})
  }
}, { threshold: 0.5 })
for (const film of films) {
  playing.observe(film)
  film.addEventListener('click', () => {
    if (film.paused) {
      delete film.dataset.stopped
      void film.play().catch(() => {})
    } else {
      film.dataset.stopped = ''
      film.pause()
    }
  })
}

// A drawing is drawn, line by line, and a diagram settles in part by part, the first time each
// comes into view.
const seen = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue
    entry.target.classList.add('in')
    seen.unobserve(entry.target)
  }
}, { threshold: 0.3 })
document.querySelectorAll('.sketch, .diagram').forEach((drawing) => {
  drawing.querySelectorAll('.d-slot').forEach((slot, at) => slot.style.setProperty('--i', at))
  seen.observe(drawing)
})

const search = document.querySelector('.search')
const input = search.querySelector('input')
const list = search.querySelector('ul')
const none = search.querySelector('p')
let index = null
let reading = null

// The index is read once, when the page is idle or the search is reached for, whichever is
// first; the browser keeps it for the next page.
function index_read() {
  reading ??= fetch('search.json')
    .then((answer) => (answer.ok ? answer.json() : []))
    .catch(() => [])
    .then((entries) => {
      index = entries.map((entry) => ({
        ...entry,
        low_title: entry.title.toLowerCase(),
        low_page: (entry.page ?? '').toLowerCase(),
        low_text: entry.text.toLowerCase(),
      }))
      return index
    })
  return reading
}
;(window.requestIdleCallback ?? ((then) => setTimeout(then, 1200)))(() => void index_read())
document.querySelector('.find').addEventListener('pointerenter', () => void index_read())

// A hit holds every word asked for. A title that is the words counts most, then one that has
// them as whole words, then one with a word that begins with them; a page comes before its own
// sections, and a section whose page is about the words a little after.
const word_start = (title, word) => title.startsWith(word) || title.includes(` ${word}`)
const whole_word = (title, word) => new RegExp(`(^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(title)

function hits(words) {
  const scored = []
  const asked = words.join(' ')
  for (const entry of index ?? []) {
    const all = `${entry.low_title} ${entry.low_page} ${entry.low_text}`
    if (!words.every((word) => all.includes(word))) continue
    let score = entry.page ? 0 : 1
    if (entry.low_title === asked) score += 8
    for (const word of words) {
      if (whole_word(entry.low_title, word)) score += 4
      else if (word_start(entry.low_title, word)) score += 3
      else if (entry.low_title.includes(word)) score += 1
      if (entry.low_page.includes(word)) score += 0.5
    }
    scored.push({ entry, score })
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, results_max)
}

// A short run of the words around the first word asked for that is not in the title, with the
// words asked for marked.
const snippet_chars = 110

function snippet(entry, words) {
  const word = words.find((each) => !entry.low_title.includes(each)) ?? words[0]
  const at = entry.low_text.indexOf(word)
  if (at < 0) return null
  // Whole words at both ends: the cut moves to the next space inside the run.
  let start = Math.max(0, at - snippet_chars / 3)
  let end = Math.min(entry.text.length, start + snippet_chars)
  if (start > 0) start = entry.text.indexOf(' ', start) + 1
  if (end < entry.text.length) end = Math.max(end - 8, entry.text.lastIndexOf(' ', end))
  const piece = entry.text.slice(start, end)
  const out = document.createElement('span')
  out.className = 'snip'
  out.append(start > 0 ? '… ' : '')
  const escaped = words.map((each) => each.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const marker = new RegExp(`(${escaped.join('|')})`, 'gi')
  piece.split(marker).forEach((part, place) => {
    if (place % 2 === 0) return out.append(part)
    const mark = document.createElement('mark')
    mark.className = 'mark'
    mark.textContent = part
    out.append(mark)
  })
  out.append(end < entry.text.length ? ' …' : '')
  return out
}

function show() {
  const words = input.value.toLowerCase().split(/\s+/).filter(Boolean)
  const found = words.length ? hits(words) : []
  list.replaceChildren(
    ...found.map(({ entry }, place) => {
      const item = document.createElement('li')
      const link = document.createElement('a')
      const title = document.createElement('b')
      const where = document.createElement('small')
      link.href = entry.href
      link.setAttribute('aria-selected', String(place === 0))
      title.textContent = entry.title
      where.textContent = entry.page ?? entry.where
      link.append(title, where)
      const words_around = snippet(entry, words)
      if (words_around) link.append(words_around)
      item.append(link)
      return item
    }),
  )
  none.hidden = !words.length || found.length > 0 || index === null
}

function open_search() {
  drawer(false)
  search.showModal()
  input.select()
  if (index) show()
  else void index_read().then(show)
}

document.querySelector('.find').addEventListener('click', open_search)
input.addEventListener('input', () => {
  if (index) show()
  else void index_read().then(show)
})
search.addEventListener('click', (event) => {
  if (event.target === search || event.target.closest('a')) search.close()
})
input.addEventListener('keydown', (event) => {
  // A search field would only clear its words on the first Escape: the search closes at once.
  if (event.key === 'Escape') {
    event.preventDefault()
    search.close()
    return
  }
  const links = [...list.querySelectorAll('a')]
  const at = links.findIndex((link) => link.getAttribute('aria-selected') === 'true')
  if (event.key === 'Enter' && links[at]) {
    event.preventDefault()
    links[at].click()
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  if (!links.length) return
  const next = (at + (event.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length
  links.forEach((link, place) => link.setAttribute('aria-selected', String(place === next)))
  links[next].scrollIntoView({ block: 'nearest' })
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') drawer(false)
  const command = event.key === 'k' && (event.metaKey || event.ctrlKey)
  const typing = event.target.closest?.('input, textarea, [contenteditable]')
  if ((command || (event.key === '/' && !typing)) && !search.open) {
    event.preventDefault()
    open_search()
  }
})
