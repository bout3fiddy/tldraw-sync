// How a chat message is read. Goal: technical names stand out even in plain text, prose stays
// prose, every word survives in order, and no message can open an unsafe link or cost
// unbounded work. Method: the design's own examples, prose that looks technical, malformed and
// hostile Markdown, and seeded random messages checked against the properties.

import { expect, test } from 'bun:test'
import {
  address_shown,
  leaves_text,
  link_href,
  markup_blocks,
  markup_length_max,
  reference_pieces,
  slip_leaves,
  type Block,
  type Inline,
  type Leaf,
} from './chat_markup'
import { reference_test } from './chat_reference'

const references = (text: string) =>
  slip_leaves(text)
    .filter((leaf) => leaf.kind === 'reference')
    .map((leaf) => leaf.text)

const leaves_of = (content: readonly Inline[]): Leaf[] =>
  content.flatMap((inline) =>
    inline.kind === 'strong' || inline.kind === 'emphasis' ? [...inline.children] : [inline],
  )

const block_leaves = (blocks: readonly Block[]): Leaf[] =>
  blocks.flatMap((block) => {
    if (block.kind === 'list') return block.items.flatMap((item) => leaves_of(item.content))

    if (block.kind === 'code' || block.kind === 'rule') return []

    return leaves_of(block.content)
  })

// Seeded, so a failing message can be replayed by its seed.
function random_of(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

test('bare paths, files, keys and names from code stand out in plain text', () => {
  const text =
    'Open server/main/index.ts; it reads ISSUER_PRIVATE_KEY and listens in /run/example. ' +
    'Then scheduleRemainingAlarmOnForegroundResume runs from src/timers/ with .env, ' +
    '$HOME, --binding, sketch_notify, timer.endsAt, process.env.NODE_ENV, ' +
    'alarms.cancelByTag(timer.id) and package.json (see README.md).'
  expect(references(text)).toEqual([
    'server/main/index.ts',
    'ISSUER_PRIVATE_KEY',
    '/run/example',
    'scheduleRemainingAlarmOnForegroundResume',
    'src/timers/',
    '.env',
    '$HOME',
    '--binding',
    'sketch_notify',
    'timer.endsAt',
    'process.env.NODE_ENV',
    'alarms.cancelByTag(timer.id)',
    'package.json',
    'README.md',
  ])
})

test('ordinary prose is never set as a reference', () => {
  const prose = [
    'iPad',
    'iPhone',
    'macOS',
    'iOS',
    'eBay',
    'JavaScript',
    'TypeScript',
    'GitHub',
    'Node.js',
    'Vue.js',
    'and/or',
    'TCP/IP',
    'km/h',
    'client/server/database',
    '21/11/2026',
    '1/2',
    'e.g',
    'i.e',
    'a.m',
    'p.m',
    'U.S',
    'example.com',
    'well-known',
    'file(s)',
    'f(x)',
    '.NET',
    '3.5',
    'v1.2.3',
    'OK',
    'USA',
    '--',
    '_()',
    'someone@example.com',
    'https://example.com/a/b.ts',
    'COVID',
  ]
  const leaked = prose.filter((word) => reference_test(word))
  expect(leaked).toEqual([])
  const sentence = 'On the iPad, e.g. at 9 a.m., use and/or — a well-known trick (on macOS too).'
  expect(references(sentence)).toEqual([])
})

test('a slip keeps every character, space and line exactly as typed', () => {
  const text = '  Two  spaces,\ttab,\n\nblank line, **not bold**, `not code` and src/a/b.ts.  '
  const leaves = slip_leaves(text)
  expect(leaves_text(leaves)).toBe(text)
  expect(leaves.filter((leaf) => leaf.kind !== 'text' && leaf.kind !== 'reference')).toEqual([])
})

test('a plain answer reads as paragraphs; numbered lines hang as a list', () => {
  const text =
    'Done. Both arrows now run down.\nSecond line kept.\n\nSteps:\n1. Start\n2. Lock\n10. Unlock'
  const blocks = markup_blocks(text)
  expect(blocks.map((block) => block.kind)).toEqual(['paragraph', 'paragraph', 'list'])
  expect(block_leaves(blocks.slice(0, 1))).toEqual([
    { kind: 'text', text: 'Done. Both arrows now run down.\nSecond line kept.' },
  ])
  const list = blocks[2]
  expect(list?.kind === 'list' && list.items.map((item) => item.marker)).toEqual([
    '1.',
    '2.',
    '10.',
  ])
})

test('a lead opens only an answer of several blocks, and only a short one', () => {
  const lead = (text: string) => {
    const first = markup_blocks(text)[0]
    return first?.kind === 'paragraph' && first.lead
  }
  expect(lead('One paragraph alone.')).toBe(false)
  expect(lead('The conclusion.\n\nThe detail.')).toBe(true)
  expect(lead('## Heading\n\nWords.')).toBe(false)
  expect(lead(`${'long '.repeat(80)}\n\nThe detail.`)).toBe(false)
})

test('headings, quotes, rules, bullets and nesting are read; unknown marks stay text', () => {
  const text = [
    '# The fix',
    '> only happens if I lock',
    '> the screen',
    '',
    '---',
    '- first',
    '  - nested',
    '* second',
    '#hashtag is not a heading',
    '#',
  ].join('\n')
  const blocks = markup_blocks(text)
  expect(blocks.map((block) => block.kind)).toEqual([
    'heading',
    'quote',
    'rule',
    'list',
    'paragraph',
  ])
  const list = blocks[3]
  expect(list?.kind === 'list' && list.items.map((item) => [item.marker, item.depth])).toEqual([
    ['•', 0],
    ['•', 1],
    ['•', 0],
  ])
  expect(block_leaves(blocks.slice(1, 2))).toEqual([
    { kind: 'text', text: 'only happens if I lock\nthe screen' },
  ])
  expect(block_leaves(blocks.slice(4))).toEqual([
    { kind: 'text', text: '#hashtag is not a heading\n#' },
  ])
})

test('fenced code keeps its exact text and indentation, even when cut off', () => {
  const code = 'await alarms.schedule({\n  at: timer.endsAt,\n\n\ttag: timer.id, // keep\n})'
  const closed = markup_blocks(`Fix:\n\`\`\`TypeScript\n${code}\n\`\`\`\nAfter.`)
  expect(closed[1]).toEqual({ kind: 'code', language: 'typescript', text: code })
  expect(closed[2]?.kind).toBe('paragraph')

  // A message cut off inside its code: the rest of the message is the code.
  const open = markup_blocks(`Fix:\n~~~~\n${code}\n\`\`\``)
  expect(open[1]).toEqual({ kind: 'code', language: null, text: `${code}\n\`\`\`` })

  // An info string that is not a language name is not trusted as one.
  const odd = markup_blocks('```<img src=x onerror=alert(1)>\nx\n```')
  expect(odd[0]).toEqual({ kind: 'code', language: null, text: 'x' })
})

test('a table keeps its columns, as code with no language', () => {
  const table = '| key | value |\n| --- | --- |\n| a | 1 |'
  expect(markup_blocks(`Here:\n\n${table}\n\nEnd.`)[1]).toEqual({
    kind: 'code',
    language: null,
    text: table,
  })
})

test('unclosed or stray marks stay as written', () => {
  const cases = ['**not closed', 'a * b * c', '2*3*4', '`unclosed code', '[x](', '**', 'a *b']

  for (const text of cases) {
    expect(leaves_text(block_leaves(markup_blocks(text)))).toBe(text)
  }
})

test('emphasis, code spans and links are read in their Markdown form', () => {
  const blocks = markup_blocks(
    '**Fix `src/a.ts`** and *then* `npm run build` at <https://a.example/x>',
  )
  expect(blocks[0]?.kind === 'paragraph' && blocks[0].content).toEqual([
    {
      kind: 'strong',
      children: [
        { kind: 'text', text: 'Fix ' },
        { kind: 'reference', text: 'src/a.ts' },
      ],
    },
    { kind: 'text', text: ' and ' },
    { kind: 'emphasis', children: [{ kind: 'text', text: 'then' }] },
    { kind: 'text', text: ' ' },
    { kind: 'code', text: 'npm run build' },
    { kind: 'text', text: ' at ' },
    { kind: 'link', text: 'https://a.example/x', href: 'https://a.example/x' },
  ])
})

test('only absolute web and mail addresses become links', () => {
  expect(link_href('https://example.com/a?b=1#c')).toBe('https://example.com/a?b=1#c')
  expect(link_href('mailto:someone@example.com')).toBe('mailto:someone@example.com')
  const refused = [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '/api/whiteboard/poll',
    '//evil.example/x',
    'https://user:secret@example.com/',
    'https:\\\\evil.example',
    'https://',
    `https://example.com/${'a'.repeat(2048)}`,
    '',
  ]
  expect(refused.map(link_href)).toEqual(refused.map(() => null))
})

// On 2026-12-08 a long bare address broke mid-name across lines on a phone: "tldraw-" then
// "sync.com". Goal: an address that is its own link's words is shown as its host and path, in
// two parts the line cuts between, the end short enough to stay whole; words stay words.
test('a bare address is shown as its place, its end kept short and whole', () => {
  const link = (text: string) => ({ text, href: link_href(text)! })
  const board = 'https://pnmgcjutgde9.tldraw-sync.com/s/7592756392000006/draw'
  expect(address_shown(link(board))).toEqual({
    start: 'pnmgcjutgde9.tldraw-sync.com/s/7592756392000006',
    end: '/draw',
  })
  expect(address_shown(link('https://a.example/docs/?q=1#top'))).toEqual({
    start: 'a.example',
    end: '/docs',
  })
  expect(address_shown(link('http://localhost:50041'))).toEqual({
    start: 'localhost:50041',
    end: '',
  })
  expect(address_shown(link('HTTPS://A.example/Path/To'))).toEqual({
    start: 'A.example/Path',
    end: '/To',
  })

  // A last part too long to keep whole gives way too, keeping its own end.
  const long = 'https://github.example/o/r/blob/main/src/a_very_long_file_name_for_testing.ts'
  expect(address_shown(link(long))).toEqual({
    start: 'github.example/o/r/blob/main/src/a_very_long_',
    end: 'file_name_for_testing.ts',
  })

  // Every address keeps its host and path whole across the two parts.
  for (const text of ['https://a.example', 'https://a.example/x/y/', 'https://a.example/x?y']) {
    const shown = address_shown(link(text))!
    expect(shown.end.length).toBeLessThanOrEqual(24)
    expect(`${shown.start}${shown.end}`).toBe(text.slice(8).split('?')[0]!.replace(/\/$/, ''))
  }

  // Words, mail and an address written without its slashes are shown as written.
  expect(address_shown({ text: 'the reference', href: 'https://a.example/x' })).toBeNull()
  expect(address_shown({ text: 'https://b.example/x', href: 'https://a.example/x' })).toBeNull()
  expect(address_shown(link('mailto:someone@example.com'))).toBeNull()
  expect(address_shown(link('https:a.example/x'))).toBeNull()
})

test('hostile text stays text: no unsafe link survives the parse', () => {
  const hostile =
    '<script>alert(1)</script> <img src=x onerror=alert(1)> [click](javascript:alert(1)) ' +
    '[x](data:text/html;base64,PHNjcmlwdD4=) <javascript:alert(1)> https://ok.example/a). ' +
    '‮gnp.exe‬'
  const leaves = block_leaves(markup_blocks(hostile))
  expect(leaves.filter((leaf) => leaf.kind === 'link')).toEqual([
    { kind: 'link', text: 'https://ok.example/a', href: 'https://ok.example/a' },
  ])
  expect(leaves_text(leaves)).toContain('<script>alert(1)</script>')
  expect(leaves_text(leaves)).toContain('[click](javascript:alert(1))')
})

test('an image is a link to choose, never a picture fetched', () => {
  const leaves = block_leaves(
    markup_blocks(
      '![chart](https://a.example/c.png) ![](https://a.example/d.png) ![x](javascript:1)',
    ),
  )
  expect(leaves).toEqual([
    { kind: 'link', text: 'chart', href: 'https://a.example/c.png' },
    { kind: 'text', text: ' ' },
    { kind: 'link', text: 'https://a.example/d.png', href: 'https://a.example/d.png' },
    { kind: 'text', text: ' ![x](javascript:1)' },
  ])
})

test('break places add and drop nothing, and fall after marks and humps', () => {
  expect(reference_pieces('scheduleRemainingAlarmOnForegroundResume')).toEqual([
    'schedule',
    'Remaining',
    'Alarm',
    'On',
    'Foreground',
    'Resume',
  ])
  expect(reference_pieces('/run/example/index.ts')).toEqual(['/run/', 'example/', 'index.', 'ts'])
  expect(reference_pieces('ISSUER_PRIVATE_KEY')).toEqual(['ISSUER_', 'PRIVATE_', 'KEY'])
  expect(reference_pieces('.env')).toEqual(['.env'])
  const long = 'a/'.repeat(200)
  expect(reference_pieces(long).join('')).toBe(long)
  expect(reference_pieces(long).length).toBeLessThanOrEqual(48)
})

test('a message longer than any valid answer is shown as written, unread', () => {
  const text = `**${'x'.repeat(markup_length_max)}**`
  expect(markup_blocks(text)).toEqual([
    { kind: 'paragraph', lead: false, content: [{ kind: 'text', text }] },
  ])
})

// Seeded random messages built from the characters Markdown and references care about.
const alphabet = [
  ...'abcAZ019 \n\n\t*_`[]()<>#>-|~/.:$@!?',
  '```',
  '```js\n',
  '**',
  'https://',
  'javascript:',
  'src/a.ts',
  'ISSUER_KEY',
  '1. ',
  '- ',
  '> ',
]

function message_random(seed: number): string {
  const random = random_of(seed)
  const length = Math.floor(random() * 160)
  let text = ''

  for (let index = 0; index < length; index += 1) {
    text += alphabet[Math.floor(random() * alphabet.length)]
  }

  return text
}

test('seeded messages: no throw, slips exact, links safe, markup-free text kept', () => {
  for (let seed = 1; seed <= 2000; seed += 1) {
    const text = message_random(seed)
    const blocks = markup_blocks(text)
    expect(leaves_text(slip_leaves(text))).toBe(text)

    for (const leaf of block_leaves(blocks)) {
      if (leaf.kind === 'link') expect(leaf.href).toMatch(/^(https?|mailto):/)
    }

    // Without marks, a paragraph's words are the source, character for character.
    const plain = text.replace(/[*_`[\]()<>#|~\-\d!$:@]/g, '').trim()

    if (plain !== '' && !plain.includes('\n')) {
      expect(leaves_text(block_leaves(markup_blocks(plain)))).toBe(plain)
    }
  }
})

test('adversarial runs of unclosed marks cost linear work', () => {
  const started_ms = performance.now()

  for (const mark of ['*', '**', '`', '[', '<', '~~~\n', '> ', '1. ', 'a/']) {
    const text = mark.repeat(Math.floor(8000 / mark.length))
    expect(markup_blocks(text).length).toBeGreaterThan(0)
  }

  expect(performance.now() - started_ms).toBeLessThan(2000)
})

test('a link to a file shows its words, never the brackets around them', () => {
  const message = [
    'See [the reader](src/client/chat_markup.ts:42),',
    '[`chat_message.tsx`](src/client/chat_message.tsx), [](docs/install.md),',
    '[notes](/Users/a/notes.md#L3) and [the doc](file:///Users/a/b.md).',
  ].join(' ')
  const leaves = block_leaves(markup_blocks(message))
  expect(leaves.filter((leaf) => leaf.kind !== 'text')).toEqual([
    { kind: 'reference', text: 'chat_message.tsx' },
    { kind: 'reference', text: 'docs/install.md' },
  ])
  expect(leaves_text(leaves)).toBe(
    'See the reader, chat_message.tsx, docs/install.md, notes and the doc.',
  )
  expect(leaves_text(block_leaves(markup_blocks('[run](javascript:alert(1)) [x](data:a)')))).toBe(
    '[run](javascript:alert(1)) [x](data:a)',
  )
})
