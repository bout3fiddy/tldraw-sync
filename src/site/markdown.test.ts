// The landing page's Worker gives an agent that asks for Markdown the page in Markdown, and anyone
// else the page; and the Markdown holds every line the page keeps for agents in its own HTML.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import { page_markdown, wants_markdown } from './markdown'
import worker from './worker'

const files: Record<string, { body: string; type: string }> = {
  '/': { body: '<!DOCTYPE html><title>Yink</title>', type: 'text/html; charset=utf-8' },
  '/index.md': { body: '# Yink', type: 'text/markdown; charset=utf-8' },
  '/site.css': { body: 'body {}', type: 'text/css' },
}
const asked: string[] = []
const env = {
  ASSETS: {
    async fetch(request: Request): Promise<Response> {
      const path = new URL(request.url).pathname
      asked.push(`${request.method} ${path}`)
      const file = files[path]
      if (file === undefined) return new Response('', { status: 404 })
      const body = request.method === 'HEAD' ? null : file.body
      return new Response(body, { headers: { 'Content-Type': file.type, ETag: '"1"' } })
    },
  },
}

function get(path: string, accept: string | null, method = 'GET'): Promise<Response> {
  const headers = accept === null ? undefined : { Accept: accept }
  return worker.fetch(new Request(`https://yink.app${path}`, { method, headers }), env)
}

test('an agent asking for Markdown is given the page in Markdown', async () => {
  const asks = [
    'text/markdown',
    'text/markdown, text/html;q=0.9',
    'text/html, text/markdown',
    'TEXT/MARKDOWN; charset=utf-8',
  ]
  for (const accept of asks) {
    const answer = await get('/', accept)
    expect(answer.status).toBe(200)
    expect(answer.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8')
    expect(await answer.text()).toBe('# Yink')
    expect(answer.headers.get('Vary')).toContain('Accept')
  }
  const head = await get('/', 'text/markdown', 'HEAD')
  expect(head.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8')
  expect(asked.at(-1)).toBe(`HEAD ${page_markdown}`)
})

test('a browser is given the page, which says where its Markdown is', async () => {
  const browser = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  const asks = [
    browser,
    '*/*',
    null,
    'text/markdown;q=0',
    'text/markdown;q=0.5, text/html',
    'text/markdown;q=nonsense',
  ]
  for (const accept of asks) {
    const answer = await get('/', accept)
    expect(answer.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    expect(await answer.text()).toStartWith('<!DOCTYPE html>')
    expect(answer.headers.get('Vary')).toContain('Accept')
    expect(answer.headers.get('Link')).toBe('</index.md>; rel="alternate"; type="text/markdown"')
  }
})

test('every other file is passed on as it is', async () => {
  const answer = await get('/site.css', 'text/markdown')
  expect(answer.headers.get('Content-Type')).toBe('text/css')
  expect(answer.headers.get('Vary')).toBeNull()
  expect((await get('/nothing', 'text/markdown')).status).toBe(404)
})

test('only text/markdown named with a weight, and not below the page, asks for Markdown', () => {
  expect(wants_markdown('text/markdown;q=0.8, text/html;q=0.8')).toBe(true)
  expect(wants_markdown('text/markdown;q=0.7, text/html;q=0.8')).toBe(false)
  expect(wants_markdown('text/markdown;q=2')).toBe(false)
  expect(wants_markdown('text/plain, text/*')).toBe(false)
  expect(wants_markdown('')).toBe(false)
})

// The page keeps its words for agents in hidden HTML too; the Markdown says all of it and more.
test('the Markdown holds every line the page keeps for agents', () => {
  const page = fs.readFileSync(new URL('../../site/index.html', import.meta.url), 'utf8')
  const markdown = fs.readFileSync(new URL('../../site/index.md', import.meta.url), 'utf8')
  const start = page.indexOf('<section class="for-agents"')
  const kept = page.slice(start, page.indexOf('</section>', start))
  const items = [...kept.matchAll(/<li>([\s\S]*?)<\/li>/g)]
  const lines = items.map((match) => match[1]!.replace(/<[^>]+>/g, '').trim())
  expect(lines.length).toBeGreaterThan(5)
  const flat = markdown.replace(/[`*]/g, '').replace(/\s+/g, ' ')
  const missing = lines.filter((line) => !line.startsWith('Install:') && !flat.includes(line))
  expect(missing).toEqual([])
  expect(markdown).toContain('https://x.com/fiddyresearch')
})

test('all three versions of the landing page point to the Yink installer and repository', () => {
  for (const file of ['index.html', 'index.md', 'llms.txt']) {
    const text = fs.readFileSync(new URL(`../../site/${file}`, import.meta.url), 'utf8')
    expect(text).toContain('curl -fsSL https://yink.app/install | sh')
    expect(text).toContain('https://github.com/bout3fiddy/yink')
    expect(text).not.toContain('tldraw-sync')
  }
})

test('only public pages move to Yink, while demo boards stay on the licensed host', async () => {
  const old = 'https://tldraw-sync.com'
  const site = 'https://yink.app'
  const visit = (url: string) => worker.fetch(new Request(url), env)
  for (const path of ['/', '/docs', '/docs/demo?q=x', '/llms.txt', '/index.md']) {
    const result = await visit(old + path)
    expect(result.status).toBe(307)
    expect(result.headers.get('location')).toBe(site + path)
  }
  for (const path of ['/demo?board=week', '/demo.html?board=knob', '/demo/']) {
    expect((await visit(site + path)).headers.get('location')).toBe(old + path)
    expect((await visit(old + path)).headers.has('location')).toBe(false)
  }
  for (const path of ['/install', '/assets/demo.js', '/boards/week/board.json']) {
    expect((await visit(old + path)).headers.has('location')).toBe(false)
  }
})
