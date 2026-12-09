// The frame every page of the documentation is set in: the header with its tabs, the list of
// the tab's pages, which is a drawer on a narrow screen, and the search.
import { assert } from '../shared/assert'
import { groups, type Group, type Page, type Tab } from './nav'

const tabs: Tab[] = ['Get started', 'Guides', 'CLI reference', 'Architecture', 'Security']
const repository = 'https://github.com/bout3fiddy/tldraw-sync'

const leaf = `<svg width="20" height="20" viewBox="0 0 26 26" aria-hidden="true">
<path d="M13 23 C13 15,6 13,4 5 C12 5,16 10,13 23 Z" fill="#2F5D46"/>
<path d="M13 23 C14 16,19 13,23 9 C23 16,18 21,13 23 Z" fill="#7D9A86"/></svg>`

const glass = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
<circle cx="11" cy="11" r="7"/><path d="M20 20 16.5 16.5"/></svg>`

function header(tab: Tab): string {
  const links = tabs.map((name) => {
    const first = groups.find((group) => group.tab === name)!.pages[0]!
    const label = name.replace(' reference', '<span class="more"> reference</span>')
    const current = name === tab ? ' aria-current="true"' : ''
    return `<a href="${first.slug}.html"${current}>${label}</a>`
  })
  return `<header class="top">
<div class="top__row">
<button class="icon menu" type="button" aria-label="Pages" aria-expanded="false">
<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>
<a class="brand" href="index.html">${leaf}tldraw-sync <span>Docs</span></a>
<button class="find" type="button" aria-label="Search">${glass}<span>Search</span>
<kbd>/</kbd></button>
<nav class="top__links"><a href="${repository}">GitHub</a><a href="../">tldraw-sync.com</a></nav>
</div>
<nav class="tabs" aria-label="Sections">${links.join('')}</nav>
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
  return `<nav class="side" aria-label="Pages">${parts.join('\n')}</nav>`
}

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
      `${page.title}</a>` : '<span></span>'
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
<meta name="theme-color" content="#F2F1E9">
<title>${title} · tldraw-sync docs</title>
<link rel="icon" href="../media/leaf.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700\
&family=Source+Code+Pro:wght@400;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="docs.css">
<link rel="stylesheet" href="diagram.css">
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
<input type="search" placeholder="Search the documentation" aria-label="Search" autocomplete="off">
<ul></ul>
<p hidden>Nothing found.</p>
</dialog>
</body>
</html>
`
  const where = group.tab === group.name ? group.tab : `${group.tab} · ${group.name}`
  return { page, where }
}
