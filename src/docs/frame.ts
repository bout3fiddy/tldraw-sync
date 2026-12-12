// The frame every page of the documentation is set in: the header with its tabs, the list of
// the tab's pages, which is a drawer on a narrow screen, and the search.
import { assert } from '../shared/assert'
import { groups, type Group, type Page, type Tab } from './nav'

const tabs: Tab[] = ['Get started', 'Guides', 'CLI reference', 'Architecture', 'Security']
const repository = 'https://github.com/bout3fiddy/tldraw-sync'

const logo = `<svg width="22" height="22" viewBox="0 0 220 220" aria-hidden="true">
<rect width="220" height="220" rx="50" fill="#2F5D46"/>
<path d="M62 40 C100 37 140 37 164 40 C178 42 184 52 184 66 C186 90 186 110 184 124 C183 138 176
146 162 147 C134 150 110 150 94 150 C82 164 68 176 52 184 C60 170 62 158 60 146 C46 142 40 132
40 120 C38 100 38 80 40 62 C41 48 50 41 62 40Z" fill="#FFFEFB"/>
<path pathLength="1" d="M66.0 126.0 L67.3 123.7 L68.5 121.8 L69.8 120.5 L71.0 120.0 L72.3 120.5
L73.5 121.8 L74.8 123.7 L76.0 126.0 L77.3 128.3 L78.5 130.2 L79.8 131.5 L81.0 132.0 L82.3 131.5
L83.5 130.2 L84.8 128.3 L86.0 126.0 L87.3 123.7 L88.5 121.8 L89.8 120.5 L91.0 120.0 L92.3 120.5
L93.5 121.8 L94.8 123.7 L96.0 126.0" fill="none" stroke="#2F5D46" stroke-width="7"
stroke-linecap="round" stroke-linejoin="round"/>
<g class="logo__quill">
<path d="M112 106 C96 80 126 52 160 56 C166 82 138 110 112 106Z" fill="#2F5D46"/>
<path pathLength="1" d="M153 63 L114 104" stroke="#FFFEFB" stroke-width="4"
stroke-linecap="round"/>
<path pathLength="1" d="M112 106 L96 124" stroke="#2F5D46" stroke-width="7"
stroke-linecap="round"/>
</g>
</svg>`

const glass = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
<circle cx="11" cy="11" r="7"/><path d="M20 20 16.5 16.5"/></svg>`

const arrow = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path d="M5 12h14M13 6l6 6-6 6"/></svg>`

// One row on a wide screen: the name, the sections, the search and the way out. On a narrower one
// the sections take a row of their own under it, and the pages are behind the menu.
function header(tab: Tab): string {
  const links = tabs.map((name) => {
    const first = groups.find((group) => group.tab === name)!.pages[0]!
    const label = name.replace(' reference', '<span class="more"> reference</span>')
    const current = name === tab ? ' aria-current="true"' : ''
    return `<a href="${first.slug}.html"${current}>${label}</a>`
  })
  return `<header class="top">
<button class="icon menu" type="button" aria-label="Pages" aria-expanded="false">
<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h10"/></svg></button>
<a class="brand" href="index.html">${logo}<b>tldraw-sync</b><span>Docs</span></a>
<nav class="tabs" aria-label="Sections">${links.join('')}</nav>
<button class="find" type="button" aria-label="Search">${glass}<span>Search the docs</span>
<kbd>/</kbd></button>
<nav class="top__links"><a href="${repository}">GitHub</a><a href="../">tldraw-sync.com</a></nav>
</header>`
}

function sidebar(tab: Tab, slug: string): string {
  const parts = groups
    .filter((group) => group.tab === tab)
    .map((group) => {
      const links = group.pages.map((page) => {
        const current = page.slug === slug ? ' aria-current="page"' : ''
        const mono = page.slug.startsWith('cli-') ? ' class="mono"' : ''
        return `<a href="${page.slug}.html"${mono}${current}>${page.title}</a>`
      })
      return `<h2>${group.name}</h2>${links.join('')}`
    })
  return `<nav class="side" aria-label="Pages" data-tab="${tab}">${parts.join('\n')}</nav>
<script>${side_kept}</script>`
}

// Before the list is first drawn it takes the place it had on the page before, when that was a
// page of the same section, so it stays still while the page turns (docs.js keeps the place). The
// page shown is brought into view only when it is out of it.
const side_kept = `(() => {
const side = document.currentScript.previousElementSibling
const here = side.querySelector('[aria-current]')
try {
  const kept = JSON.parse(sessionStorage.getItem('docs-side') ?? 'null')
  if (kept && kept.tab === side.dataset.tab) side.scrollTop = kept.top
} catch {}
if (here && (here.offsetTop < side.scrollTop ||
  here.offsetTop + here.offsetHeight > side.scrollTop + side.clientHeight)) {
  side.scrollTop = here.offsetTop - side.clientHeight / 2
}
})()`

// Previous and next page within a tab's own reading order. The CLI reference has none: it is
// looked things up in, not read through.
function pager(tab: Tab, slug: string): string {
  if (tab === 'CLI reference') return ''

  const list: Page[] = groups.filter((group) => group.tab === tab).flatMap((group) => group.pages)
  const at = list.findIndex((page) => page.slug === slug)
  const before = list[at - 1]
  const after = list[at + 1]
  const link = (page: Page | undefined, way: 'prev' | 'next', word: string) =>
    page ? `<a class="p-${way}" href="${page.slug}.html" rel="${way}"><small>${word}</small>` +
      `<span>${page.title}${way === 'next' ? arrow : ''}</span></a>` : '<span></span>'
  return `<nav class="pager" aria-label="Reading order">${link(before, 'prev', 'Previous')}` +
    `${link(after, 'next', 'Next')}</nav>`
}

function group_of(slug: string): Group {
  const group = groups.find((each) => each.pages.some((page) => page.slug === slug))
  assert(group !== undefined, `${slug} is in a list`)
  return group
}

export function frame_html(slug: string, words: string): { page: string; where: string } {
  const group = group_of(slug)
  const title = group.pages.find((page) => page.slug === slug)!.title
  const page = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#FBFAF6">
<title>${title}, tldraw-sync docs</title>
<link rel="icon" href="../media/logo.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700&display=swap"
rel="stylesheet">
<link rel="stylesheet" href="docs.css">
<link rel="stylesheet" href="diagram.css">
<script>document.documentElement.classList.add('js')</script>
<script src="docs.js" defer></script>
</head>
<body>
<a class="skip" href="#words">Skip to the page</a>
${header(group.tab)}
<div class="frame">
${sidebar(group.tab, slug)}
<main id="words">
${words}
${pager(group.tab, slug)}
</main>
</div>
<div class="scrim"></div>
<dialog class="search" aria-label="Search the documentation">
<label class="search__field">${glass}<input type="search" placeholder="Search the docs"
aria-label="Search" autocomplete="off" spellcheck="false"><kbd>esc</kbd></label>
<ul></ul>
<p hidden>Nothing found.</p>
</dialog>
</body>
</html>
`
  const where = group.tab === group.name ? group.tab : `${group.tab}, ${group.name}`
  return { page, where }
}
