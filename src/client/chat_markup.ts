// A chat message as it is read: paragraphs, headings, lists, quotes and code, and the
// technical names within the words. Pure and bounded, so every rule is checked without a
// browser. Nothing here becomes HTML: the result is data that React renders as text. Markup
// that is not recognised, unclosed or unsafe stays the text it was, so no word is lost.

import { assert } from '../shared/assert'
import { reference_test } from './chat_reference'

// Longer than any valid message (4000 code points, at most 8000 UTF-16 units). Longer text is
// shown as written, unparsed, rather than parsed at a cost nobody planned for.
export const markup_length_max = 16_384

// A closing mark is looked for this far ahead, so a run of unclosed marks costs linear work.
const inline_span_length_max = 1024
const list_depth_max = 3
const link_href_length_max = 2048
const reference_length_max = 256
const reference_pieces_max = 48
const language_length_max = 32

// A lead states the answer before the detail. A long first paragraph stays at body size.
const lead_length_max = 320

export type Leaf =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'reference'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'link'; readonly text: string; readonly href: string }

export type Inline =
  | Leaf
  | { readonly kind: 'strong'; readonly children: readonly Leaf[] }
  | { readonly kind: 'emphasis'; readonly children: readonly Leaf[] }

export type ListItem = {
  readonly marker: string
  readonly depth: number
  readonly content: readonly Inline[]
}

export type Block =
  | { readonly kind: 'paragraph'; readonly lead: boolean; readonly content: readonly Inline[] }
  | { readonly kind: 'heading'; readonly content: readonly Inline[] }
  | { readonly kind: 'quote'; readonly content: readonly Inline[] }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: readonly ListItem[] }
  | { readonly kind: 'code'; readonly language: string | null; readonly text: string }
  | { readonly kind: 'rule' }

assert(inline_span_length_max < markup_length_max, 'a span is shorter than a message')
assert(reference_length_max < inline_span_length_max, 'a reference fits in a span')

const fence_open_pattern = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/
const fence_close_pattern = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const heading_pattern = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/
const rule_pattern = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const quote_pattern = /^ {0,3}> ?(.*)$/
const list_pattern = /^( *)([-*+•]|\d{1,3}[.)])[ \t]+(\S.*)$/
const table_rule_pattern = /^ *\|?(?: *:?-{3,}:? *\|)+ *(?::?-{3,}:? *)?$/
const language_pattern = /^[a-z0-9][a-z0-9+#.-]*$/

// The blocks of a message, in order. Blank lines separate blocks and are not kept.
export function markup_blocks(text: string): Block[] {
  if (text.length > markup_length_max) {
    return [{ kind: 'paragraph', lead: false, content: [{ kind: 'text', text }] }]
  }

  const lines = text.replaceAll('\r\n', '\n').split('\n')
  const blocks: Block[] = []
  let index = 0

  while (index < lines.length) {
    const before = index
    index = block_next(lines, index, blocks)
    assert(index > before, 'each block consumes at least one line')
    assert(index <= lines.length, 'a block ends within the message')
  }

  assert(blocks.length <= lines.length, 'at most one block per line')
  const first = blocks[0]

  if (
    blocks.length >= 2 &&
    first?.kind === 'paragraph' &&
    inline_length(first.content) <= lead_length_max
  ) {
    blocks[0] = { ...first, lead: true }
  }

  return blocks
}

function block_next(lines: readonly string[], start: number, out: Block[]): number {
  const line = lines[start]
  assert(line !== undefined, 'a block starts on a line')

  if (line.trim() === '') return start + 1

  const fence = fence_open_pattern.exec(line)

  if (fence !== null) return code_fenced(lines, start, fence, out)

  const heading = heading_pattern.exec(line)

  if (heading !== null && heading[1] !== '') {
    out.push({ kind: 'heading', content: inline_parse(heading[1] ?? '') })
    return start + 1
  }

  if (rule_pattern.test(line)) {
    out.push({ kind: 'rule' })
    return start + 1
  }

  if (quote_pattern.test(line)) return quote_collect(lines, start, out)

  if (list_pattern.test(line)) return list_collect(lines, start, out)

  if (table_starts(lines, start)) return table_collect(lines, start, out)

  return paragraph_collect(lines, start, out)
}

// Whether a line opens a block of its own, and so ends a paragraph or list item above it.
function block_opens(line: string): boolean {
  return (
    fence_open_pattern.test(line) ||
    (heading_pattern.exec(line)?.[1] ?? '') !== '' ||
    rule_pattern.test(line) ||
    quote_pattern.test(line) ||
    list_pattern.test(line)
  )
}

// A fenced block runs to its closing fence or, in a cut-off message, to the end.
function code_fenced(
  lines: readonly string[],
  start: number,
  fence: RegExpExecArray,
  out: Block[],
): number {
  const indent = (fence[1] ?? '').length
  const mark = fence[2] ?? ''
  assert(mark.length >= 3, 'a fence is three marks or more')
  const language = (fence[3] ?? '').toLowerCase()
  const body: string[] = []
  let index = start + 1

  while (index < lines.length) {
    const line = lines[index] ?? ''
    const close = fence_close_pattern.exec(line)?.[1]

    if (close !== undefined && close[0] === mark[0] && close.length >= mark.length) {
      index += 1
      break
    }

    const leading = line.length - line.trimStart().length
    body.push(line.slice(Math.min(indent, leading)))
    index += 1
  }

  const known = language.length <= language_length_max && language_pattern.test(language)
  out.push({ kind: 'code', language: known ? language : null, text: body.join('\n') })
  return index
}

function quote_collect(lines: readonly string[], start: number, out: Block[]): number {
  const body: string[] = []
  let index = start

  while (index < lines.length) {
    const match = quote_pattern.exec(lines[index] ?? '')

    if (match === null) break

    body.push(match[1] ?? '')
    index += 1
  }

  assert(body.length >= 1, 'a quote has a line')
  out.push({ kind: 'quote', content: inline_parse(body.join('\n')) })
  return index
}

type ItemDraft = { marker: string; depth: number; lines: string[] }

// Consecutive items of one kind of list. A blank line between items keeps the list; an
// indented line under an item continues its words. An unindented line ends the list, as it
// does in plain text.
function list_collect(lines: readonly string[], start: number, out: Block[]): number {
  const ordered = list_ordered(lines[start] ?? '')
  assert(ordered !== null, 'a list starts with an item')
  const drafts: ItemDraft[] = []
  let index = start

  while (index < lines.length) {
    const line = lines[index] ?? ''
    const match = list_pattern.exec(line)

    if (match !== null) {
      const depth = Math.min(list_depth_max, Math.floor((match[1] ?? '').length / 2))

      if (depth === 0 && list_ordered(line) !== ordered) break

      drafts.push({ marker: match[2] ?? '', depth, lines: [match[3] ?? ''] })
      index += 1
      continue
    }

    if (line.trim() === '') {
      const next = lines[index + 1]

      if (next === undefined || list_ordered(next) === null) break

      index += 1
      continue
    }

    const last = drafts.at(-1)

    if (last === undefined || block_opens(line) || !/^[ \t]/.test(line)) break

    last.lines.push(line.trimStart())
    index += 1
  }

  assert(drafts.length >= 1, 'a list has an item')
  const items = drafts.map((draft) => ({
    marker: /\d/.test(draft.marker) ? draft.marker : '•',
    depth: draft.depth,
    content: inline_parse(draft.lines.join('\n')),
  }))
  out.push({ kind: 'list', ordered, items })
  return index
}

function list_ordered(line: string): boolean | null {
  const match = list_pattern.exec(line)

  if (match === null) return null

  return /\d/.test(match[2] ?? '')
}

// A table keeps its columns as written, in fixed-width type, like code with no language.
function table_starts(lines: readonly string[], start: number): boolean {
  const head = lines[start] ?? ''
  const rule = lines[start + 1] ?? ''
  return head.trimStart().startsWith('|') && rule.includes('|') && table_rule_pattern.test(rule)
}

function table_collect(lines: readonly string[], start: number, out: Block[]): number {
  let index = start

  while (index < lines.length && (lines[index] ?? '').trimStart().startsWith('|')) index += 1

  assert(index >= start + 2, 'a table has a head and a rule')
  out.push({ kind: 'code', language: null, text: lines.slice(start, index).join('\n') })
  return index
}

function paragraph_collect(lines: readonly string[], start: number, out: Block[]): number {
  let index = start + 1

  while (index < lines.length) {
    const line = lines[index] ?? ''

    if (line.trim() === '' || block_opens(line)) break

    index += 1
  }

  const text = lines.slice(start, index).join('\n')
  assert(text.trim() !== '', 'a paragraph has words')
  out.push({ kind: 'paragraph', lead: false, content: inline_parse(text) })
  return index
}

function inline_length(content: readonly Inline[]): number {
  let length = 0

  for (const inline of content) {
    if (inline.kind === 'strong' || inline.kind === 'emphasis') {
      for (const leaf of inline.children) length += leaf.text.length
    } else {
      length += inline.text.length
    }
  }

  return length
}

// The words of a paragraph: strong and emphasised runs, and within and around them, code,
// links and references. Emphasis never nests, so no parse recurses.
export function inline_parse(text: string): Inline[] {
  const out: Inline[] = []
  let start = 0
  let index = 0

  while (index < text.length) {
    const char = text[index]

    if (char === '`' || char === '[') {
      index = leaf_at(text, index)?.end ?? index + 1
      continue
    }

    const span = char === '*' ? emphasis_at(text, index) : null

    if (span === null) {
      index += 1
      continue
    }

    out.push(...leaf_parse(text.slice(start, index)))
    out.push({
      kind: span.kind,
      children: leaf_parse(text.slice(span.inner_start, span.inner_end)),
    })
    index = span.end
    start = index
  }

  out.push(...leaf_parse(text.slice(start)))
  assert(start <= text.length, 'the parse ends within the text')
  return out
}

type Span = { kind: 'strong' | 'emphasis'; inner_start: number; inner_end: number; end: number }

const word_char = /[\p{L}\p{N}_]/u
const space_char = /\s/

// `**strong**` or `*emphasis*`, opened before a word and closed after one, as in Markdown.
// `2*3*4` and `a * b` stay text.
function emphasis_at(text: string, index: number): Span | null {
  const strong = text.startsWith('**', index)
  const mark = strong ? '**' : '*'
  const inner_start = index + mark.length
  const before = text[index - 1]
  const first = text[inner_start]

  if (first === undefined || space_char.test(first) || first === '*') return null

  if (before !== undefined && word_char.test(before)) return null

  const limit = Math.min(text.length, inner_start + inline_span_length_max)
  let at = inner_start + 1

  while (at < limit) {
    if (text[at] === '`') {
      at = leaf_at(text, at)?.end ?? at + 1
      continue
    }

    const closes =
      text.startsWith(mark, at) &&
      !space_char.test(text[at - 1] ?? ' ') &&
      text[at + mark.length] !== '*' &&
      text[at - 1] !== '*' &&
      !word_char.test(text[at + mark.length] ?? ' ')

    if (closes)
      return {
        kind: strong ? 'strong' : 'emphasis',
        inner_start,
        inner_end: at,
        end: at + mark.length,
      }

    at += 1
  }

  return null
}

// Code, links and references in a run of words, everything else as text.
export function leaf_parse(text: string): Leaf[] {
  const out: Leaf[] = []
  let start = 0
  let index = 0

  while (index < text.length) {
    const found = leaf_at(text, index)

    if (found === null) {
      index += 1
      continue
    }

    assert(found.end > index, 'a found leaf has text')
    words_push(out, text.slice(start, index))

    if (found.leaf.kind === 'text') text_push(out, found.leaf.text)
    else out.push(found.leaf)

    index = found.end
    start = index
  }

  words_push(out, text.slice(start))
  return out
}

type Found = { leaf: Leaf; end: number }

const backticks_pattern = /`+/y
const link_pattern = /\[([^[\]\n]{0,512})\]\(([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)/y
const autolink_pattern = /<((?:https?:\/\/|mailto:)[^\s<>]{1,2048})>/iy
const url_pattern = /https?:\/\/[^\s<>"'`]{1,2048}/iy

function leaf_at(text: string, index: number): Found | null {
  const char = text[index]

  if (char === '`') return code_span_at(text, index)

  if (char === '[') return link_at(text, index)

  // An image is never fetched: `![words](url)` is a link a person may choose to open.
  if (char === '!' && text[index + 1] === '[') {
    const found = link_at(text, index + 1)

    if (found === null || found.leaf.kind !== 'text') return found

    return { leaf: { kind: 'text', text: `!${found.leaf.text}` }, end: found.end }
  }

  if (char === '<') {
    autolink_pattern.lastIndex = index
    const match = autolink_pattern.exec(text)
    const href = match === null ? null : link_href(match[1] ?? '')

    if (match === null || href === null) return null

    return { leaf: { kind: 'link', text: match[1] ?? '', href }, end: index + match[0].length }
  }

  if ((char === 'h' || char === 'H') && !word_char.test(text[index - 1] ?? ' ')) {
    return url_at(text, index)
  }

  return null
}

// `code` between equal runs of backticks. A path or name in backticks is a reference.
function code_span_at(text: string, index: number): Found | null {
  backticks_pattern.lastIndex = index
  const run = backticks_pattern.exec(text)?.[0] ?? ''
  assert(run.length >= 1, 'a code span opens with a backtick')
  const limit = Math.min(text.length, index + run.length + inline_span_length_max)
  let at = text.indexOf(run, index + run.length)

  while (at !== -1 && at < limit) {
    const longer = text[at + run.length] === '`' || text[at - 1] === '`'

    if (!longer) {
      let inner = text.slice(index + run.length, at)

      if (inner.trim() === '') return null

      if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ')) {
        inner = inner.slice(1, -1)
      }

      const kind = reference_test(inner) ? 'reference' : 'code'
      return { leaf: { kind, text: inner }, end: at + run.length }
    }

    at = text.indexOf(run, at + run.length + 1)
  }

  return null
}

// `[words](url)`. A link to a file or a place in one, which a browser cannot open, shows its
// words, a path as a reference. Any other unsafe address leaves the whole of it as it was.
function link_at(text: string, index: number): Found | null {
  link_pattern.lastIndex = index
  const match = link_pattern.exec(text)

  if (match === null) return null

  const end = index + match[0].length
  const href = link_href(match[2] ?? '')

  if (href === null && place_test(match[2] ?? '')) {
    return { leaf: place_words(match[1] ?? '', match[2] ?? ''), end }
  }

  if (href === null) return { leaf: { kind: 'text', text: match[0] }, end }

  // Words or, with none, the address itself: a link is never empty.
  return { leaf: { kind: 'link', text: (match[1] ?? '').trim() || href, href }, end }
}

const place_suffix_pattern = /(?::\d{1,9}(?:[:-]\d{1,9})?|#[\w-]{1,64})$/

// A file, a directory or a line in one: `src/a.ts`, `a.ts:42`, `/Users/a/b.md#L3`,
// `file:///Users/a/b.md`.
function place_test(address: string): boolean {
  if (/^file:\/\/\/\S/i.test(address)) return true

  return reference_test(address.replace(place_suffix_pattern, ''))
}

// The words of a link to a place: in backticks, code or a reference as they would be alone;
// a path, a reference; with none, the place itself.
function place_words(words: string, address: string): Leaf {
  let shown = words.trim()

  if (shown.length >= 3 && shown.startsWith('`') && shown.endsWith('`')) {
    const inner = shown.slice(1, -1).trim()

    if (inner !== '' && !inner.includes('`')) {
      return { kind: reference_test(inner) ? 'reference' : 'code', text: inner }
    }
  }

  if (shown === '') shown = address

  return { kind: reference_test(shown) || shown === address ? 'reference' : 'text', text: shown }
}

// A bare web address, without the punctuation that ends the sentence around it.
function url_at(text: string, index: number): Found | null {
  url_pattern.lastIndex = index
  const match = url_pattern.exec(text)

  if (match === null) return null

  let raw = match[0]

  while (raw.length > 0 && /[.,;:!?'"”’)\]]$/.test(raw)) {
    const closing = raw.endsWith(')')

    if (closing && count_of(raw, '(') >= count_of(raw, ')')) break

    raw = raw.slice(0, -1)
  }

  const href = link_href(raw)

  if (href === null) return null

  return { leaf: { kind: 'link', text: raw, href }, end: index + raw.length }
}

function count_of(text: string, char: string): number {
  let count = 0

  for (const each of text) if (each === char) count += 1

  return count
}

const link_protocols: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:'])

// The address a link may open: an absolute web or mail address, as the browser would read it,
// or nothing. Scripts, data, files, relative paths and credentials in the address are refused.
export function link_href(raw: string): string | null {
  if (raw.length === 0 || raw.length > link_href_length_max) return null

  if (/[\u0000- \u007f-\u009f\\]/.test(raw)) return null

  let url: URL

  try {
    url = new URL(raw)
  } catch {
    return null
  }

  if (!link_protocols.has(url.protocol)) return null

  if (url.username !== '' || url.password !== '') return null

  if (url.protocol !== 'mailto:' && url.hostname === '') return null

  assert(url.href.length > 0, 'a parsed address has a form')
  return url.href
}

// A path's last part longer than this is cut too, so the end kept whole never fills a narrow
// thread by itself.
const address_end_length_max = 24

// A web address as a link shows it, in two parts: where the thread is too narrow for both,
// the start gives way, cut with an ellipsis, and the end is kept.
export type AddressShown = { readonly start: string; readonly end: string }

// A link whose words are its own web address shows its host and path as written, without
// the scheme, query or fragment, split where the path's last part begins: the middle of a
// long address gives way, and the host and the end, which tell links apart, stay. A link
// with its own words, or to mail, shows those: null.
export function address_shown(link: { text: string; href: string }): AddressShown | null {
  assert(link.href.length > 0, 'a link has an address')

  if (link_href(link.text) !== link.href || !/^https?:\/\//i.test(link.text)) return null

  const written = link.text.replace(/^https?:\/\//i, '')
  const place = (written.split(/[?#]/, 1)[0] ?? '').replace(/\/+$/, '')
  assert(place.length > 0, 'a web address names a host')
  const cut = Math.max(place.lastIndexOf('/'), place.length - address_end_length_max, 0)
  const shown = { start: place.slice(0, cut), end: place.slice(cut) }
  assert(shown.end.length <= address_end_length_max, 'the end kept whole is short')
  return shown.start === '' ? { start: shown.end, end: '' } : shown
}

// The words of a person's own message: technical names stand out; nothing else is read as
// markup, because the person typed exactly what they meant.
export function slip_leaves(text: string): Leaf[] {
  if (text.length > markup_length_max) return [{ kind: 'text', text }]

  const out: Leaf[] = []
  words_push(out, text)
  assert(leaves_text(out) === text, 'a slip keeps every character')
  return out
}

export function leaves_text(leaves: readonly Leaf[]): string {
  return leaves.map((leaf) => leaf.text).join('')
}

function text_push(out: Leaf[], text: string): void {
  if (text === '') return

  const last = out.at(-1)

  if (last?.kind === 'text') {
    out[out.length - 1] = { kind: 'text', text: last.text + text }
    return
  }

  out.push({ kind: 'text', text })
}

const word_pattern = /\S+/g

// Words that name files, directories, keys or code become references; all else stays text.
function words_push(out: Leaf[], text: string): void {
  let last = 0

  for (const match of text.matchAll(word_pattern)) {
    const at = match.index
    const core = reference_core(match[0])

    if (core === null) continue

    text_push(out, text.slice(last, at + core.start))
    out.push({ kind: 'reference', text: match[0].slice(core.start, core.end) })
    last = at + core.end
  }

  assert(last <= text.length, 'references lie within the text')
  text_push(out, text.slice(last))
}

// The part of a word that is a reference, without the punctuation of the sentence around it.
function reference_core(word: string): { start: number; end: number } | null {
  if (word.length > reference_length_max + 4) return null

  let start = 0
  let end = word.length

  while (start < end && '([{"\'“‘<'.includes(word[start] ?? '')) start += 1

  while (end > start && '.,;:!?"\'”’>'.includes(word[end - 1] ?? '')) end -= 1

  while (end > start && (word[end - 1] === ')' || word[end - 1] === ']')) {
    const core = word.slice(start, end)
    const open = word[end - 1] === ')' ? '(' : '['

    if (count_of(core, open) >= count_of(core, word[end - 1] ?? '')) break

    end -= 1

    while (end > start && '.,;:!?"\'”’'.includes(word[end - 1] ?? '')) end -= 1
  }

  if (!reference_test(word.slice(start, end))) return null

  return { start, end }
}

// Where a long reference may break at a narrow width: after a slash, dot, underscore, dash
// or colon, and between the humps of a camelCase name. Shown as <wbr>: nothing is added to the
// text, so it copies exactly as written.
export function reference_pieces(text: string): string[] {
  const pieces: string[] = []
  let start = 0

  for (let index = 1; index < text.length; index += 1) {
    const before = text[index - 1] ?? ''
    const char = text[index] ?? ''
    const after_mark = '/._-:'.includes(before) && !'/._-:'.includes(char)
    const hump = /[a-z0-9]/.test(before) && /[A-Z]/.test(char)
    const room = pieces.length < reference_pieces_max - 1

    if ((after_mark || hump) && index - start >= 2 && room) {
      pieces.push(text.slice(start, index))
      start = index
    }
  }

  pieces.push(text.slice(start))
  assert(pieces.join('') === text, 'breaks add and drop nothing')
  assert(pieces.length <= reference_pieces_max, 'breaks are bounded')
  return pieces
}
