// The documentation's few moving parts: the drawer of pages on a narrow screen, copying code,
// and a search over an index built with the pages. Every page reads without this file.
const results_max = 12

const drawer = (open) => {
  document.body.classList.toggle('drawn', open)
  document.querySelector('.menu').setAttribute('aria-expanded', String(open))
}

document.querySelector('.menu').addEventListener('click', () => {
  drawer(!document.body.classList.contains('drawn'))
})
document.querySelector('.scrim').addEventListener('click', () => drawer(false))
document.querySelector('.side').addEventListener('click', (event) => {
  if (event.target.closest('a')) drawer(false)
})
matchMedia('(min-width: 1000px)').addEventListener('change', () => drawer(false))

// The current page is brought into view in its list, without moving the page itself.
const here = document.querySelector('.side a[aria-current]')
if (here) {
  const side = document.querySelector('.side')
  side.scrollTop = Math.max(0, here.offsetTop - side.clientHeight / 2)
}
document.querySelector('.tabs a[aria-current]')?.scrollIntoView({ block: 'nearest' })

async function copy(button) {
  const text = button.closest('.code').querySelector('pre').innerText.trimEnd()
  try {
    await navigator.clipboard.writeText(text)
    button.textContent = 'Copied'
  } catch {
    // Without https there is no clipboard to write: the words are selected to be copied.
    getSelection().selectAllChildren(button.closest('.code').querySelector('pre'))
    button.textContent = 'Selected'
  }
  setTimeout(() => (button.textContent = 'Copy'), 1600)
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('.code__copy')
  if (button) void copy(button)
})

const search = document.querySelector('.search')
const input = search.querySelector('input')
const list = search.querySelector('ul')
const none = search.querySelector('p')
let index = null

async function index_read() {
  if (index) return index
  const answer = await fetch('search.json')
  index = answer.ok ? await answer.json() : []
  return index
}

// A hit holds every word asked for; one in the title counts most.
function hits(words) {
  const scored = []
  for (const entry of index ?? []) {
    const title = entry.title.toLowerCase()
    const all = `${title} ${entry.text}`.toLowerCase()
    if (!words.every((word) => all.includes(word))) continue
    const score = words.filter((word) => title.includes(word)).length
    scored.push({ entry, score })
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, results_max)
}

function show() {
  const words = input.value.toLowerCase().split(/\s+/).filter(Boolean)
  const found = words.length ? hits(words) : []
  list.replaceChildren(
    ...found.map(({ entry }, place) => {
      const item = document.createElement('li')
      const link = document.createElement('a')
      const where = document.createElement('small')
      link.href = entry.href
      link.textContent = entry.title
      link.setAttribute('aria-selected', String(place === 0))
      where.textContent = entry.where
      link.append(where)
      item.append(link)
      return item
    }),
  )
  none.hidden = !words.length || found.length > 0
}

function open_search() {
  drawer(false)
  search.showModal()
  input.select()
  void index_read().then(show)
}

document.querySelector('.find').addEventListener('click', open_search)
input.addEventListener('input', show)
search.addEventListener('click', (event) => {
  if (event.target === search || event.target.closest('a')) search.close()
})
input.addEventListener('keydown', (event) => {
  const links = [...list.querySelectorAll('a')]
  const at = links.findIndex((link) => link.getAttribute('aria-selected') === 'true')
  if (event.key === 'Enter' && links[at]) links[at].click()
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const next = (at + (event.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length
  links.forEach((link, place) => link.setAttribute('aria-selected', String(place === next)))
  links[next]?.scrollIntoView({ block: 'nearest' })
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') drawer(false)
  const command = event.key === 'k' && (event.metaKey || event.ctrlKey)
  if ((event.key === '/' || command) && !search.open) {
    event.preventDefault()
    open_search()
  }
})
