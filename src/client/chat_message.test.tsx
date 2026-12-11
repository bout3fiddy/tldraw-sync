// A chat message as React renders it. Goal: hostile text is only ever text, links are safe
// and open apart from the board, code and slips keep every character, and break places add
// nothing to the words. Method: render to markup on the server and read it back.

import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { AnswerText, SlipText } from './chat_message'
import { PlaceGo } from './place_go'

// The text a reader would select and copy: markup removed, entities read.
function text_of(html: string): string {
  return html
    .replace(/<wbr\/?>/g, '')
    .replace(/<[^>]*>/g, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&')
}

const hostile = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '[click](javascript:alert(1))',
  '[data](data:text/html,<b>x</b>)',
  '<javascript:alert(1)>',
  '<a href="javascript:alert(1)">a</a>',
  '<iframe src="https://evil.example"></iframe>',
  '![image](https://tracker.example/pixel.png)',
  '```html\n<script>alert(2)</script>\n```',
  '`<style>*{display:none}</style>`',
].join('\n\n')

test('hostile text renders as text: no element, handler, frame or image is made', () => {
  const drawn = renderToStaticMarkup(<AnswerText text={hostile} />)
  // The chat's own copy in the code block carries its own mark; nothing else is drawn.
  const mark = String.raw`<svg [^>]*><path d="[^"<>]*"><\/path><\/svg>`
  const button = String.raw`<button [^>]*class="button chat-code__copy"[^>]*>`
  const copy = new RegExp(String.raw`${button}${mark}<\/button>`, 'g')
  expect(drawn.match(copy)?.length).toBe(1)
  const html = drawn.replace(copy, '')
  expect(html).not.toMatch(/<(script|img|iframe|style|object|embed|svg|math|form|input)\b/i)
  expect(html).not.toMatch(/<[^>]*\son[a-z]+=/i)
  expect(html).not.toMatch(/href="(?!https:\/\/|http:\/\/|mailto:)/)
  expect(html).not.toContain('javascript:alert(1)"')
  expect(text_of(html)).toContain('<script>alert(1)</script>')
  expect(text_of(html)).toContain('[click](javascript:alert(1))')

  // An image is a link a person can choose, never a request made on its own.
  expect(html).not.toMatch(/<[^>]*\ssrc=/i)
})

test('a safe link opens apart from the board and names its address', () => {
  const html = renderToStaticMarkup(<AnswerText text="See [the reference](https://a.example/x)." />)
  expect(html).toContain('href="https://a.example/x"')
  expect(html).toContain('target="_blank"')
  expect(html).toContain('rel="noopener noreferrer nofollow"')
  expect(html).toContain('referrerPolicy="no-referrer"')
  expect(text_of(html)).toBe('See the reference.')
})

// On 2026-12-08 the iPad's home-screen icon stayed unpaired: a pairing link tapped in its chat
// opened in the browser, which keeps its own pairing apart from the icon's.
test("a link to the board's own address opens in place; any other opens apart", () => {
  const own = 'https://k3f9q2mz7x4c.tldraw-sync.com:50443'
  const kept = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const here = new URL(`${own}/s/0123456789abcdef/draw`)
  Object.defineProperty(globalThis, 'location', { value: here, configurable: true })

  try {
    const pairing = `${own}/s/0123456789abcdef/draw#device=${'a'.repeat(32)}`
    const text = `Pair: ${pairing} or https://a.example/x`
    const links = renderToStaticMarkup(<AnswerText text={text} />).match(/<a [^>]*>/g) ?? []
    expect(links.length).toBe(2)
    expect(links[0]).toContain(`href="${pairing}"`)
    expect(links[0]).not.toContain('target=')
    expect(links[1]).toContain('target="_blank"')
    expect(links.every((link) => link.includes('rel="noopener noreferrer nofollow"'))).toBe(true)
  } finally {
    if (kept === undefined) delete (globalThis as { location?: unknown }).location
    else Object.defineProperty(globalThis, 'location', kept)
  }
})

// On 2026-12-08 a long bare address broke mid-name across lines on a phone. Goal: an address
// as its own words shows its place in two parts for the line to cut between, and is named and
// opened by the whole of it; a link with its own words shows those.
test('a bare address shows its place, named and opened by the whole address', () => {
  const address = 'https://pnmgcjutgde9.tldraw-sync.com/s/7592756392000006/draw#pair=x'
  const html = renderToStaticMarkup(
    <AnswerText text={`Reload: ${address} or [the reference](https://a.example/x/y).`} />,
  )
  const links = html.match(/<a [^>]*>.*?<\/a>/g) ?? []
  expect(links.length).toBe(2)
  expect(links[0]).toContain(`href="${address}"`)
  expect(links[0]).toContain(`title="${address}"`)
  expect(links[0]).toContain(`aria-label="${address}"`)
  expect(links[0]).toContain(
    '<span class="chat-text__link-start">pnmgcjutgde9.tldraw-sync.com/s/7592756392000006</span>' +
      '<span class="chat-text__link-end">/draw</span>',
  )
  expect(links[1]).not.toContain('aria-label=')
  expect(links[1]).not.toContain('data-address')
  expect(text_of(links[1]!)).toBe('the reference')
})

test('code keeps its exact text, indentation and blank lines, coloured or not', () => {
  const code = 'await alarms.schedule({\n  sound: "chime",\n\n\trepeat: false, // <b>\n})'

  for (const language of ['ts', 'cobol', '']) {
    const html = renderToStaticMarkup(<AnswerText text={`\`\`\`${language}\n${code}\n\`\`\``} />)
    const inner = /<pre[^>]*><code>([\s\S]*)<\/code><\/pre>/.exec(html)?.[1] ?? ''
    expect(text_of(inner)).toBe(code)
    expect(inner.includes('chat-code__keyword')).toBe(language === 'ts')
  }
})

test('references break at narrow widths with <wbr>, and copy as written', () => {
  const words = 'Run scheduleRemainingAlarmOnForegroundResume in server/main/index.ts now.'
  const html = renderToStaticMarkup(<SlipText text={words} />)
  expect(html).toContain('<code class="chat-text__reference">schedule<wbr/>Remaining<wbr/>')
  expect(text_of(html)).toBe(words)
  expect(html.match(/chat-text__reference/g)?.length).toBe(2)
})

test('a slip keeps the spaces and lines of what was typed, and reads no Markdown', () => {
  const typed = '  **two** spaces\n\n# not a heading\n1. not a list'
  const html = renderToStaticMarkup(<SlipText text={typed} />)
  expect(text_of(html)).toBe(typed)
  expect(html).not.toMatch(/<(strong|h3|ol|ul)\b/)
})

test('an answer is set as a lead, quote, heading, hanging list and paragraphs', () => {
  const answer = [
    'It rings twice.',
    '',
    '> only happens if I lock the screen',
    '',
    '## What happens',
    '',
    '1. You start a timer.',
    '2. You lock it.',
  ].join('\n')
  const html = renderToStaticMarkup(<AnswerText text={answer} />)
  expect(html).toMatch(/^<div class="chat-text"><p class="chat-text__paragraph" data-lead="true">/)
  expect(html).toContain('<blockquote class="chat-text__quote">only happens')
  expect(html).toContain('<h3 class="chat-text__heading">What happens</h3>')
  expect(html).toContain('<ol class="chat-text__list" style="--chat-gutter:1.65em">')
  expect(html).toContain('<span class="chat-text__marker">2.</span>')
})

// A pinned comment is its place. Goal: on a page with a canvas every comment is one thing to
// press, named for what it shows, and without a canvas it stays words.
test('a pinned comment is pressed to go to its place only where there is a canvas', () => {
  const answer = [
    'Two pieces.',
    '',
    'Comments on shapes:',
    '1. [shape:a @144] Where a request finds its agent',
    '2. [shape:b shape:c] The drawing',
  ].join('\n')
  const plain = renderToStaticMarkup(<AnswerText text={answer} />)
  expect(plain).not.toContain('<button')
  expect(text_of(plain)).toBe('Two pieces.1Where a request finds its agent2The drawing · 2 shapes')

  const placed = renderToStaticMarkup(
    <PlaceGo.Provider value={() => true}>
      <AnswerText text={answer} />
    </PlaceGo.Provider>,
  )
  expect(placed.match(/<button type="button" class="chat__place"/g)?.length).toBe(2)
  expect(placed).toContain('aria-label="Show on the canvas: Where a request finds its agent"')
  expect(text_of(placed)).toBe(text_of(plain))
  expect(placed).not.toContain('@144')
})
