// Builds the documentation into <site>/docs: each page's words set in one frame, with the lists,
// the diagrams, the CLI's pages and a search index. Its style and script are site/docs/, copied
// there with the rest of the site.
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { cli_overview, cli_page, html_escape } from './cli_pages'
import { diagram_html } from './diagram'
import { diagrams } from './diagrams'
import { frame_html } from './frame'
import { cli_commands_listed, cli_slug, pages_all } from './nav'

const pages_dir = path.join(import.meta.dirname, 'pages')

// `<code-block title="…">` is a dark panel with a Copy button. A line that begins with # is a
// comment. `<clip name="boards/code" size="1416x984">words</clip>` is a silent looping video with
// its still shown first. `<diagram name="…">` is one of diagrams.ts.
export function page_expand(words: string): string {
  const blocks = words.replace(
    /<code-block title="([^"]*)">\n?([\s\S]*?)<\/code-block>/g,
    (_, title: string, code: string) => {
      const lines = code.trimEnd().replace(/^(\s*)(#.*)$/gm, '$1<i>$2</i>')
      return `<figure class="code"><figcaption class="code__head">${title}` +
        `<button class="code__copy" type="button">Copy</button></figcaption>` +
        `<pre>${lines}</pre></figure>`
    },
  )
  const clips = blocks.replace(
    /<clip name="([a-z/-]+)" size="(\d+)x(\d+)"( tall)?>([^<]*)<\/clip>/g,
    (_, name: string, w: string, h: string, tall: string | undefined, said: string) =>
      `<figure class="shot${tall ? ' tall' : ''}"><video src="../media/${name}.mp4" ` +
      `poster="../media/${name}.webp" width="${w}" height="${h}" muted loop playsinline controls ` +
      `preload="none" aria-label="${said}"></video><figcaption>${said}</figcaption></figure>`,
  )
  return clips.replace(/<diagram name="([a-z-]+)"><\/diagram>/g, (_, name: string) => {
    const diagram = diagrams[name]
    assert(diagram !== undefined, `no diagram is called ${name}`)
    return diagram_html(name, diagram)
  })
}

function page_words(slug: string): string {
  if (slug === 'cli') return cli_overview()

  const command = cli_commands_listed.find((name) => cli_slug(name) === slug)

  if (command !== undefined) return cli_page(command)

  return page_expand(fs.readFileSync(path.join(pages_dir, `${slug}.html`), 'utf8'))
}

const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()

export function docs_build(site: string): number {
  assert(path.isAbsolute(site), 'the site is an absolute folder')
  const out = path.join(site, 'docs')
  fs.mkdirSync(out, { recursive: true })
  const index: { href: string; title: string; where: string; text: string }[] = []

  for (const page of pages_all) {
    const words = page_words(page.slug)
    const html = frame_html(page.slug, words)
    fs.writeFileSync(path.join(out, `${page.slug}.html`), html.page)
    const title = html_escape(page.title) === page.title ? page.title : page.slug
    index.push({ href: `${page.slug}.html`, title, where: html.where, text: plain(words) })
  }

  fs.writeFileSync(path.join(out, 'search.json'), JSON.stringify(index))
  return index.length
}

if (import.meta.main) {
  const count = docs_build(path.resolve(process.argv[2] ?? 'dist-site'))
  console.log(`docs: ${count} pages`)
}
