// A block: a range of a file shown on the board as real text. It is a stock text shape in the
// monospace face, one paragraph a line, exactly the file's words. What it is a range of is kept
// in the shape's meta under `block_key`: the language, the label and the first line's number.
// So the record stays plain text, and the board checks, hashes, reads and pictures it as it
// does any other. Colour, the card behind and the line numbers are drawn by a page from that
// meta and are never stored (`src/client/board_block.tsx`).
//
// Meta is writable by any page and any agent: what is under the key is data, read here within
// bounds, and anything else is no block.

import { toRichText } from '@tldraw/tlschema'
import { assert } from './assert'
import { segment_points } from './ink_points'

export const block_key = 'block'

// One block is at most this much text: what the tokenizer colours in one pass, and well
// inside one record.
export const block_lines_max = 400
export const block_text_bytes_max = 16 * 1024
export const block_label_length_max = 120
export const block_first_max = 10_000_000

// The names a block's language may take, each one the tokenizer knows. A file's extension is
// its language when it is one of these.
export const block_languages = [
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc', 'json5',
  'py', 'sh', 'bash', 'zsh', 'go', 'rs', 'swift',
  'typescript', 'javascript', 'python', 'shell', 'rust',
] as const

// The size and scale a block is set at, and what a page makes of them: 18px by 0.75. The
// monospace face advances 0.6 of its size a character, and a line is 1.35 of it tall.
export const block_scale = 0.75
const block_size_px = 18
const advance_ratio = 0.6
const line_ratio = 1.35
const size_px: Readonly<Record<string, number>> = { s: 18, m: 24, l: 36, xl: 44 }

// The card a page draws behind a block reaches past its text, in the text's own pixels before
// its scale: a head for the path, a gutter for the line numbers, and a margin all round. It is
// never narrower than its path needs.
export const block_card = { head_px: 46, pad_px: 20, foot_px: 18, gutter_px: 22, min_px: 280 }

// Between a new block's text and what is above it: the card's head, and some air.
export const block_gap_px = 96

// How far the card reaches past the text on each side, on the page. `width_px` and `size_px`
// are the text's width and type size before its scale.
export function block_overhang(last: number, width_px: number, size_px: number, scale: number) {
  assert(Number.isSafeInteger(last) && last >= 1, 'the last line has a number')
  assert(width_px >= 0 && size_px > 0 && scale > 0, 'the text has a size')
  const { head_px, pad_px, foot_px, gutter_px, min_px } = block_card
  const left_px = String(last).length * size_px * advance_ratio + gutter_px + pad_px
  const right_px = Math.max(pad_px, min_px - left_px - width_px)
  return {
    left: left_px * scale,
    top: head_px * scale,
    right: right_px * scale,
    bottom: foot_px * scale,
  }
}

export type Block = {
  readonly language: string | null
  readonly label: string
  readonly first: number
}

// The block a shape carries, or null.
export function block_read(meta: unknown): Block | null {
  const held = meta !== null && typeof meta === 'object' ? (meta as Record<string, unknown>) : {}
  const value = held[block_key] as Partial<Record<keyof Block, unknown>> | null | undefined

  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null

  const { language, label, first } = value

  if (language !== null && !block_languages.some((known) => known === language)) return null

  if (typeof label !== 'string' || !label_valid(label)) return null

  if (typeof first !== 'number' || !Number.isSafeInteger(first)) return null

  if (first < 1 || first > block_first_max) return null

  assert(label.length <= block_label_length_max, 'a block that is read has a bounded label')
  assert(language === null || typeof language === 'string', 'a language is a known name')
  return { language: language as string | null, label, first }
}

const label_valid = (label: string): boolean => {
  const code_of = (char: string) => char.codePointAt(0) ?? 0
  const printable = [...label].every(
    (char) => code_of(char) >= 0x20 && ![0x7f, 0x2028, 0x2029].includes(code_of(char)),
  )
  return label.trim() !== '' && label.length <= block_label_length_max && printable
}

// The language a file's name says, or null: its extension, when the tokenizer knows it.
export function block_language(file: string): string | null {
  assert(typeof file === 'string', 'a file has a name')
  const base = file.slice(file.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  const extension = dot <= 0 ? '' : base.slice(dot + 1).toLowerCase()
  const known = block_languages.find((name) => name === extension)
  assert(known === undefined || known.length > 0, 'a known language has a name')
  return known ?? null
}

export type BlockText =
  | { readonly ok: true; readonly lines: readonly string[]; readonly first: number }
  | { readonly ok: false; readonly problem: string }

// The lines of `text` from `from` to `to`, counted from 1, as a block shows them: a tab is two
// spaces, nothing trails a line, and the words are otherwise exact. A range may run past the
// end of the file and stops there. Refused whole, with the rule it broke.
export function block_text(text: string, from: number | null, to: number | null): BlockText {
  assert(from === null || Number.isSafeInteger(from), 'a first line is a whole number')
  assert(to === null || Number.isSafeInteger(to), 'a last line is a whole number')

  if (text.includes(String.fromCharCode(0))) {
    return { ok: false, problem: 'It holds a NUL byte: it is not text.' }
  }

  const all = text.split('\n')

  if (all.at(-1) === '') all.pop()

  const first = from ?? 1
  const last = Math.min(to ?? all.length, all.length)

  if (first < 1 || (to !== null && to < first)) {
    return { ok: false, problem: 'Lines run from a first line of 1 or more to a last after it.' }
  }

  if (first > all.length) {
    const problem = `The file has ${all.length} lines: line ${first} is past its end.`
    return { ok: false, problem }
  }

  if (last - first + 1 > block_lines_max) {
    return { ok: false, problem: `A block shows at most ${block_lines_max} lines: name a range.` }
  }

  const lines = all.slice(first - 1, last).map((line) => line.replaceAll('\t', '  ').trimEnd())
  return lines_bounded(lines, first)
}

function lines_bounded(lines: readonly string[], first: number): BlockText {
  assert(lines.length >= 1 && lines.length <= block_lines_max, 'a range holds a bounded count')
  assert(first >= 1, 'lines are counted from 1')

  if (first > block_first_max) return { ok: false, problem: 'The first line is too far in.' }

  if (lines.every((line) => line === '')) {
    return { ok: false, problem: 'Those lines are empty: there is nothing to show.' }
  }

  if (new TextEncoder().encode(lines.join('\n')).length > block_text_bytes_max) {
    const problem = `A block shows at most ${block_text_bytes_max} bytes: name a smaller range.`
    return { ok: false, problem }
  }

  return { ok: true, lines, first }
}

// What a block's head says: the path and the lines, or the line.
export function block_title(block: Block, lines_count: number): string {
  assert(Number.isSafeInteger(lines_count) && lines_count >= 1, 'a block has a line')
  const last = block.first + lines_count - 1
  const range = last === block.first ? String(last) : `${block.first}–${last}`
  assert(range.length > 0, 'a range is said')
  return `${block.label} · ${range}`
}

export type BlockPlace = {
  readonly x: number
  readonly y: number
  readonly parent: string
  readonly index: string
}

// The text shape of a block, as an edit adds it.
export function block_shape(lines: readonly string[], block: Block, place: BlockPlace) {
  assert(lines.length >= 1 && lines.length <= block_lines_max, 'a block holds a bounded count')
  assert(block_read({ [block_key]: block }) !== null, 'a block is written as it is read')
  const columns = Math.max(...lines.map((line) => line.length))
  return {
    id: 'shape:new-block',
    typeName: 'shape',
    type: 'text',
    parentId: place.parent,
    index: place.index,
    x: place.x,
    y: place.y,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: { [block_key]: { language: block.language, label: block.label, first: block.first } },
    props: {
      color: 'black',
      size: 's',
      font: 'mono',
      textAlign: 'start',
      autoSize: true,
      scale: block_scale,
      w: Math.ceil(columns * block_size_px * advance_ratio) + 1,
      richText: toRichText(lines.join('\n')),
    },
  }
}

type Json = Record<string, unknown>
type Extent = { left: number; top: number; right: number; bottom: number }

const number_of = (value: unknown, otherwise: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : otherwise

// Where a new block goes on a scene: on its first page, under everything there with a gap, its
// card's edge at the left edge of what is there, and in front. `last` is its last line's
// number, which sets how wide its gutter is. An estimate from the records alone: a turned
// shape is taken as it lay before it was turned.
export function block_place(records: readonly unknown[], last: number): BlockPlace {
  const held = records.filter((r): r is Json => r !== null && typeof r === 'object')
  const pages = held.filter((record) => record.typeName === 'page')
  const page = pages.find((record) => record.id === 'page:page') ?? pages[0]
  const parent = typeof page?.id === 'string' ? page.id : 'page:page'
  const shapes = new Map(
    held.filter((r) => r.typeName === 'shape' && typeof r.id === 'string').map((r) => [r.id, r]),
  )
  let all: Extent | null = null
  let top_index = ''
  assert(shapes.size <= records.length, 'shapes are some of the records')

  for (const shape of shapes.values()) {
    const origin = shape_origin(shape, shapes, parent)

    if (origin === null) continue

    const extent = shape_extent(shape, origin)
    all = all === null ? extent : extent_join(all, extent)

    if (shape.parentId === parent && typeof shape.index === 'string' && shape.index > top_index) {
      top_index = shape.index
    }
  }

  // A key with one more digit sorts just after it, and before the key that follows.
  const index = top_index === '' ? 'a1' : `${top_index}V`
  assert(index > top_index, 'a new block is in front')
  const x = (all?.left ?? 0) + block_overhang(last, 0, block_size_px, block_scale).left
  return { x, y: all === null ? 0 : all.bottom + block_gap_px, parent, index }
}

// Where a shape's own corner is on the page, through the groups it is in, or null when it is
// not on this page.
function shape_origin(shape: Json, shapes: ReadonlyMap<unknown, Json>, page: string) {
  const depth_max = 16
  let x = 0
  let y = 0
  let at: Json | undefined = shape
  assert(page.length > 0, 'a page is named')

  for (let depth = 0; depth < depth_max && at !== undefined; depth += 1) {
    x += number_of(at.x, 0)
    y += number_of(at.y, 0)

    if (at.parentId === page) return { x, y }

    at = shapes.get(at.parentId)
  }

  assert(Number.isFinite(x) && Number.isFinite(y), 'a corner is a place')
  return null
}

function extent_join(a: Extent, b: Extent): Extent {
  assert(a.left <= a.right && a.top <= a.bottom, 'an extent has its corners in order')
  assert(b.left <= b.right && b.top <= b.bottom, 'an extent has its corners in order')
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  }
}

// The box a shape takes from its corner: its width and height, its text's lines, or its points.
function shape_extent(shape: Json, origin: { x: number; y: number }): Extent {
  const props = (shape.props !== null && typeof shape.props === 'object' ? shape.props : {}) as Json
  const scale = number_of(props.scale, 1)
  assert(Number.isFinite(origin.x) && Number.isFinite(origin.y), 'a corner is a place')
  const points = shape_points(props).map((p) => ({ x: p.x * scale, y: p.y * scale }))
  let w = number_of(props.w, 0)
  let h = number_of(props.h, 0)

  if (shape.type === 'text') {
    const paragraphs = (props.richText as { content?: unknown } | undefined)?.content
    const lines_count = Array.isArray(paragraphs) ? Math.max(1, paragraphs.length) : 1
    w *= scale
    h = lines_count * (size_px[String(props.size)] ?? size_px.m!) * line_ratio * scale
  }

  const xs = [0, w, ...points.map((point) => point.x)]
  const ys = [0, h, ...points.map((point) => point.y)]
  const extent = {
    left: origin.x + Math.min(...xs),
    top: origin.y + Math.min(...ys),
    right: origin.x + Math.max(...xs),
    bottom: origin.y + Math.max(...ys),
  }
  assert(extent.left <= extent.right && extent.top <= extent.bottom, 'a box has its corners')
  return extent
}

const points_count_max = 20_000

// The points a stroke, a line or an arrow is drawn through, in the shape's own coordinates,
// plain or packed.
function shape_points(props: Json): { x: number; y: number }[] {
  const found: unknown[] = [props.start, props.end]
  assert(props !== null && typeof props === 'object', 'a shape has properties')
  const segments = Array.isArray(props.segments) ? props.segments : []

  for (const segment of segments.slice(0, points_count_max) as Array<object | null>) {
    if (found.length < points_count_max) found.push(...segment_points(segment))
  }

  if (props.points !== null && typeof props.points === 'object') {
    found.push(...Object.values(props.points as object).slice(0, points_count_max))
  }

  const points = found
    .slice(0, points_count_max)
    .map((point) => point as { x?: unknown; y?: unknown } | null)
    .filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y))
  assert(points.length <= points_count_max, 'the points looked at are bounded')
  return points as { x: number; y: number }[]
}
