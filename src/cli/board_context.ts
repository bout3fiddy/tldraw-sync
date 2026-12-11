// What a board keeps for its agents, in a folder of its own the person can open, so that an
// agent joining it knows the board without digging through it. Each board has one folder:
//
//   ~/tldraw-sync/boards/Mechanics (acc4ecca1f00000c)/
//     AGENTS.md    what the board is for and what was decided: its agents add to it
//     CLAUDE.md    one line, @AGENTS.md, as Claude reads CLAUDE.md and every other agent AGENTS.md
//     brief.md     the board as it is now, written by the host from the board itself
//     pages/       one note per page, kept by the desk while the board is quiet
//     code         a link to a folder of code, for a board whose agents work in code
//   ~/tldraw-sync/parts/   drawings worth drawing again, shared by every board
//
// Agents start in the board's folder, or in its code when it has a link to some. Nothing here
// is an agent's own memory, so Claude and ChatGPT read the same.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import { shape_is_guest } from '../shared/multiplayer'
import { area_text, regions_of, type Box, type MapItem, type Region } from './board_map'

export const brief_chars_max = 8000
const page_words_max = 40
const word_chars_max = 140
const chat_lines_max = 12
const chat_line_chars_max = 300
const folder_name_chars_max = 60
const note_chars_max = 2000
export const agents_chars_max = 8000

// Where the folders are: ~/tldraw-sync for the board's own data, and beside the data of any
// other board, as a test's or a throwaway board's, so those never reach the person's folder.
export function context_home(data: string, data_own: string, home_dir = os.homedir()): string {
  const own = path.resolve(data) === path.resolve(data_own)
  const home = own ? path.join(home_dir, 'tldraw-sync') : path.join(path.resolve(data), 'home')
  assert(path.isAbsolute(home), 'the context home is a definite place')
  return home
}

export type Project = { id: string; parent?: string; boards: string[] }

// The boards of the tree a board is in: every board under the topmost project above it.
export function tree_boards(projects: readonly Project[], session: string): string[] {
  const by_id = new Map(projects.map((project) => [project.id, project]))
  let top = projects.find((project) => project.boards.includes(session))

  for (let depth = 0; depth < 32 && top?.parent !== undefined; depth++) {
    const parent = by_id.get(top.parent)

    if (parent === undefined) break

    top = parent
  }

  if (top === undefined) return []

  const boards: string[] = []
  const pending = [top.id]

  for (let seen = 0; pending.length > 0 && seen < 256; seen++) {
    const id = pending.shift()!
    boards.push(...(by_id.get(id)?.boards ?? []))
    pending.push(...projects.filter((p) => p.parent === id).map((p) => p.id))
  }

  return boards.filter((board) => board !== session)
}

// The code a board new here works in: the code of the boards of its tree, when they have
// folders here, whether or not they have code; else the folder the agent was set up to work in,
// unless that is only the home folder.
export function code_for_new(
  home: string,
  tree: readonly string[],
  agent_folder: string,
  home_dir = os.homedir(),
): string | null {
  const folders = tree.map((board) => folder_find(home, board)).filter((f) => f !== null)

  if (folders.length > 0) return folders.map(code_of).find((code) => code !== null) ?? null

  return path.resolve(agent_folder) === path.resolve(home_dir) ? null : agent_folder
}

// A name that is safe as one part of a path, and still reads as the name.
export function name_cleaned(name: string): string {
  // Cut by whole characters, and no half of a pair kept: the disk would spell it otherwise.
  const cleaned = name
    .replace(/[\p{Cs}\ufffd]/gu, '')
    .replace(/[/\\:\0]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^\.+/u, '')
  const cut = Array.from(cleaned).slice(0, folder_name_chars_max).join('').trim()
  return cut === '' ? 'Untitled' : cut
}

export const folder_name = (name: string | null, session: string) =>
  `${name_cleaned(name ?? 'Untitled board')} (${session})`

// The board's folder, found by its id whatever it was called, and named as the board is now.
export function folder_find(home: string, session: string): string | null {
  const boards = path.join(home, 'boards')
  const suffix = ` (${session})`

  if (!fs.existsSync(boards)) return null

  const found = fs.readdirSync(boards).find((entry) => entry.endsWith(suffix))
  return found === undefined ? null : path.join(boards, found)
}

export type BoardFolder = { folder: string; code: string | null; created: boolean }

// Makes the board's folder if it has none, renames it after the board, and fills in what is
// missing. A new board takes the code of a board of its own project tree, when one has code.
export function folder_ensure(
  home: string,
  session: string,
  name: string | null,
  code_of_new: string | null,
): BoardFolder {
  const wanted = path.join(home, 'boards', folder_name(name, session))
  const found = folder_find(home, session)

  // A folder the person wrote the board's words into before any agent came (http_settings.ts)
  // holds those words alone: to its first agent it is new.
  const created = found === null || !fs.existsSync(path.join(found, 'CLAUDE.md'))

  if (found === null) fs.mkdirSync(wanted, { recursive: true, mode: 0o700 })
  else if (found !== wanted && !fs.existsSync(wanted)) fs.renameSync(found, wanted)

  const folder = found !== null && fs.existsSync(found) ? found : wanted
  fs.mkdirSync(path.join(folder, 'pages'), { recursive: true, mode: 0o700 })
  file_ensure(path.join(folder, 'AGENTS.md'), agents_template(name ?? session))
  file_ensure(path.join(folder, 'CLAUDE.md'), '@AGENTS.md\n')

  const link = path.join(folder, 'code')
  const linked = fs.lstatSync(link, { throwIfNoEntry: false }) !== undefined

  if (created && code_of_new !== null && !linked) fs.symlinkSync(code_of_new, link)

  parts_ensure(home)
  readme_ensure(home)
  return { folder, code: code_of(folder), created }
}

// The board's folder, made bare when the board has none yet: its first agent makes the rest of
// it, and links its code, as for a new board (folder_ensure). The folder is found again once
// made, as the disk may not spell a name as it was given. Null when it could not be made.
export function folder_bare(home: string, session: string, name: string | null): string | null {
  assert(board_id_pattern.test(session), 'a board is named by its id')

  if (folder_find(home, session) === null) {
    fs.mkdirSync(path.join(home, 'boards', folder_name(name, session)), {
      recursive: true,
      mode: 0o700,
    })
  }

  return folder_find(home, session)
}

// A deleted board's folder goes with it: its notes, its brief and its code link, never the code
// the link leads to. The parts it saved stay on the shelf, for every board. False when it had none.
export function folder_remove(home: string, session: string): boolean {
  assert(board_id_pattern.test(session), 'a board is named by its id')
  const folder = folder_find(home, session)

  if (folder === null) return false

  assert(path.dirname(folder) === path.join(home, 'boards'), 'only a board folder is removed')
  fs.rmSync(folder, { recursive: true, force: true })
  return true
}

// The code a board's agents work in: where its code link leads, if it leads somewhere.
export function code_of(folder: string): string | null {
  const link = path.join(folder, 'code')

  try {
    const target = fs.realpathSync(link)
    return fs.statSync(target).isDirectory() ? target : null
  } catch {
    return null
  }
}

export function parts_ensure(home: string): string {
  const parts = path.join(home, 'parts')
  fs.mkdirSync(parts, { recursive: true, mode: 0o700 })
  file_ensure(path.join(parts, 'README.md'), parts_readme)
  return parts
}

function readme_ensure(home: string): void {
  file_ensure(path.join(home, 'README.md'), home_readme)
}

function file_ensure(file: string, text: string): void {
  if (!fs.existsSync(file)) fs.writeFileSync(file, text, { mode: 0o600 })
}

const agents_template = (board: string) =>
  [
    `# ${board}`,
    '',
    'About: ',
    '',
    'What this board is for, what has been decided on it, and how its people like things done.',
    'The line "About:" above says in one plain sentence what the board is about: its agents',
    'write it once they know, and keep it true. The person reads it on Home.',
    'Agents of this board add here what should outlast a conversation, and keep it short:',
    'brief.md says what is on the board now, and pages/ holds a note for each page.',
    '',
  ].join('\n')

const parts_readme = [
  '# Parts',
  '',
  'Drawings worth drawing again, shared by every board. A part is a folder: a program that',
  'prints the adds of a whiteboard-edit (staff lines and notes, a chart, a clef), and README.md',
  'saying what it draws, what it takes, and how to run it. Look here before drawing something',
  'hard, and save a part here when you have made something worth drawing again.',
  '',
].join('\n')

const home_readme = [
  '# tldraw-sync',
  '',
  'Each board keeps a folder in boards/, named after it, for its agents: AGENTS.md says what',
  'the board is for, brief.md what is on it now, pages/ a note for each page. A board whose',
  'agents should work in code has a link named code in its folder, to that code. parts/ holds',
  'drawings any board can draw again.',
  '',
].join('\n')

// The words of a page's note, by the page's name, as a file of the board's folder.
export function note_file(folder: string, page_name: string): string {
  const file = path.join(folder, 'pages', `${name_cleaned(page_name)}.md`)
  assert(file.startsWith(path.join(folder, 'pages')), 'a note stays in its folder')
  return file
}

export function text_read(file: string, chars_max: number): string | null {
  try {
    const text = fs.readFileSync(file, 'utf8').trim()
    return text === '' ? null : text.slice(0, chars_max)
  } catch {
    return null
  }
}

export const note_read = (folder: string, page_name: string) =>
  text_read(note_file(folder, page_name), note_chars_max)

export const agents_md_read = (folder: string) =>
  text_read(path.join(folder, 'AGENTS.md'), agents_chars_max)

export function note_write(folder: string, page_name: string, text: string): void {
  const note = text.trim().slice(0, note_chars_max)
  assert(note !== '', 'a note has words')
  text_write(note_file(folder, page_name), `${note}\n`)
}

export function text_write(file: string, text: string): void {
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, text, { mode: 0o600 })
  fs.renameSync(temporary, file)
}

// ---- The brief: the board as it is now, from its records and its chat. ----

export type SceneRecord = {
  id: string
  typeName?: string
  type?: string
  name?: string
  parentId?: string
  x?: number
  y?: number
  rotation?: number
  props?: Record<string, unknown>
}

export type ChatLine = { who: string; text: string; at_ms: number }

export type BriefInput = {
  board: string
  records: readonly SceneRecord[]
  agents: readonly string[]
  chat: readonly ChatLine[]
}

export type PageSeen = {
  id: string
  name: string
  words: string[]
  counts: string
  regions: Region[]
}

// Each page, with its words in reading order, top to bottom and left to right, how many
// shapes of each kind it holds, and the regions its shapes fall into.
export function pages_seen(records: readonly SceneRecord[]): PageSeen[] {
  const by_id = new Map(records.map((record) => [record.id, record]))
  const pages = records.filter((record) => record.typeName === 'page')
  const shapes = records.filter((record) => record.typeName === 'shape' && !shape_is_guest(record))

  return pages.map((page) => {
    const mine = shapes.filter((shape) => page_of(shape, by_id) === page.id)
    const placed = mine
      .map((shape) => ({ words: shape_words(shape), at: place_of(shape, by_id) }))
      .filter((item): item is { words: string; at: Place } => item.words !== null)
      .sort((a, b) => Math.round(a.at.y / 40) - Math.round(b.at.y / 40) || a.at.x - b.at.x)
    return {
      id: page.id,
      name: page.name ?? page.id,
      words: placed.map((item) => item.words),
      counts: counts_of(mine),
      regions: regions_of(page_items(records, page.id, by_id)),
    }
  })
}

export function page_of(shape: SceneRecord, by_id: Map<string, SceneRecord>): string | null {
  let parent = shape.parentId

  for (let depth = 0; depth < 64 && parent !== undefined; depth++) {
    if (parent.startsWith('page:')) return parent

    parent = by_id.get(parent)?.parentId
  }

  return null
}

export type Place = { x: number; y: number }

// Where a shape is on its page: its own place within each group or frame it sits in, added up.
export function place_of(shape: SceneRecord, by_id: Map<string, SceneRecord>): Place {
  let x = shape.x ?? 0
  let y = shape.y ?? 0
  let parent = by_id.get(shape.parentId ?? '')

  for (let depth = 0; depth < 64 && parent !== undefined; depth++) {
    if (parent.typeName !== 'shape') break

    x += parent.x ?? 0
    y += parent.y ?? 0
    parent = by_id.get(parent.parentId ?? '')
  }

  return { x, y }
}

// ---- Where a shape is drawn: its box on the page, from its record alone. ----

const font_units: Record<string, number> = { s: 18, m: 24, l: 36, xl: 44 }
const note_units = 200

// The box a shape takes on its page, upright around it when it is turned. Sizes come from the
// record, with no canvas to measure words: a text's box is reckoned from its letters, near
// enough to say where it is. A group has none: its children are placed themselves.
export function box_of(shape: SceneRecord, by_id: Map<string, SceneRecord>): Box | null {
  const size = size_of(shape)

  if (size === null) return null

  const at = place_of(shape, by_id)
  const turn = shape.rotation ?? 0
  const corners = [
    [size.x, size.y], [size.x + size.w, size.y],
    [size.x, size.y + size.h], [size.x + size.w, size.y + size.h],
  ].map(([x, y]) => ({
    x: at.x + x! * Math.cos(turn) - y! * Math.sin(turn),
    y: at.y + x! * Math.sin(turn) + y! * Math.cos(turn),
  }))
  const left = Math.min(...corners.map((corner) => corner.x))
  const top = Math.min(...corners.map((corner) => corner.y))
  const box = {
    x: left,
    y: top,
    w: Math.max(...corners.map((corner) => corner.x)) - left,
    h: Math.max(...corners.map((corner) => corner.y)) - top,
  }
  return Object.values(box).every(Number.isFinite) ? box : null
}

// A shape's own box, from its own corner and before any turn.
function size_of(shape: SceneRecord): Box | null {
  const props = shape.props ?? {}
  const number = (value: unknown, otherwise = 0) =>
    typeof value === 'number' && Number.isFinite(value) ? value : otherwise
  const scale = number(props.scale, 1)

  if (shape.type === 'group') return null

  if (shape.type === 'text') return text_size(props, scale)

  if (shape.type === 'note') {
    const side = note_units * scale
    return { x: 0, y: 0, w: side, h: side + number(props.growY) * scale }
  }

  if (shape.type === 'arrow') {
    return points_box([props.start, props.end], 1, 1)
  }

  if (shape.type === 'line') {
    const points = typeof props.points === 'object' && props.points !== null ? props.points : {}
    return points_box(Object.values(points), scale, scale)
  }

  if (shape.type === 'draw' || shape.type === 'highlight') {
    const segments = Array.isArray(props.segments) ? props.segments : []
    const points = segments.flatMap((segment: { points?: unknown }) =>
      Array.isArray(segment?.points) ? segment.points : [],
    )
    // A stroke's scale is the weight of its line: its points are stretched by scaleX and scaleY.
    return points_box(points, number(props.scaleX, 1), number(props.scaleY, 1))
  }

  const w = number(props.w) * (shape.type === 'geo' ? scale : 1)
  const h = (number(props.h) + number(props.growY)) * (shape.type === 'geo' ? scale : 1)
  return { x: 0, y: 0, w, h }
}

function text_size(props: Record<string, unknown>, scale: number): Box {
  const font = (font_units[String(props.size)] ?? font_units.m!) * scale
  const letter = font * 0.55
  const lines = (rich_plain(props.richText) || String(props.text ?? '')).split(' / ')
  const longest = Math.max(1, ...lines.map((line) => line.length))
  const fixed = props.autoSize === false && typeof props.w === 'number' && props.w > 0
  const w = fixed ? (props.w as number) * scale : longest * letter
  const wrapped = (line: string) => Math.max(1, Math.ceil((line.length * letter) / w))
  const rows = lines.reduce((sum, line) => sum + wrapped(line), 0)
  return { x: 0, y: 0, w, h: rows * font * 1.35 }
}

function points_box(points: readonly unknown[], scale_x: number, scale_y: number): Box | null {
  const seen = points.filter(
    (point): point is { x: number; y: number } =>
      typeof point === 'object' && point !== null &&
      Number.isFinite((point as { x?: unknown }).x) &&
      Number.isFinite((point as { y?: unknown }).y),
  )

  if (seen.length === 0) return null

  const xs = seen.map((point) => point.x * scale_x)
  const ys = seen.map((point) => point.y * scale_y)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  return { x: left, y: top, w: Math.max(...xs) - left, h: Math.max(...ys) - top }
}

type ArrowEnds = { start?: string; end?: string }

// An arrow bound to shapes runs between them, wherever its own record last put its ends.
function arrow_box(
  arrow: SceneRecord,
  ends: ArrowEnds,
  by_id: Map<string, SceneRecord>,
): Box | null {
  const at = place_of(arrow, by_id)
  const point = (bound: string | undefined, own: unknown) => {
    const target = by_id.get(bound ?? '')
    const box = target === undefined ? null : box_of(target, by_id)

    if (box !== null) return { x: box.x + box.w / 2, y: box.y + box.h / 2 }

    const { x, y } = (own ?? {}) as { x?: unknown; y?: unknown }
    return typeof x === 'number' && typeof y === 'number' ? { x: at.x + x, y: at.y + y } : null
  }
  const from = point(ends.start, arrow.props?.start)
  return points_box([from, point(ends.end, arrow.props?.end)], 1, 1)
}

// The map of one page: its shapes as the map takes them, and the regions they fall into.
export function page_items(
  records: readonly SceneRecord[],
  page: string,
  by_id = new Map(records.map((record) => [record.id, record])),
): MapItem[] {
  const items: MapItem[] = []
  const ends = new Map<string, ArrowEnds>()

  for (const record of records) {
    const binding = record as SceneRecord & { fromId?: string; toId?: string }

    if (binding.typeName !== 'binding' || binding.fromId === undefined) continue

    const end = binding.props?.terminal === 'start' ? 'start' : 'end'
    ends.set(binding.fromId, { ...ends.get(binding.fromId), [end]: binding.toId })
  }

  for (const shape of records) {
    if (shape.typeName !== 'shape' || shape_is_guest(shape) || page_of(shape, by_id) !== page) {
      continue
    }

    const connector = shape.type === 'arrow' || shape.type === 'line'
    const bound = ends.get(shape.id)
    const box = (bound && arrow_box(shape, bound, by_id)) || box_of(shape, by_id)

    if (box === null) continue

    items.push({ id: shape.id, box, words: shape_words(shape), connector })
  }

  return items
}

// A shape's words as one line: its text, its label, or a frame's name.
export function shape_words(shape: SceneRecord): string | null {
  const props = shape.props ?? {}
  const rich = rich_plain(props.richText)
  const plain = typeof props.text === 'string' ? props.text : ''
  const named = shape.type === 'frame' && typeof props.name === 'string' ? props.name : ''
  const words = (rich || plain || named).replace(/\s+/gu, ' ').trim()

  if (words === '') return null

  return words.length > word_chars_max ? `${words.slice(0, word_chars_max)}…` : words
}

// The words of tldraw's rich text, each paragraph after the last.
export function rich_plain(value: unknown): string {
  const out: string[] = []
  const pending: unknown[] = [value]

  for (let seen = 0; pending.length > 0 && seen < 10_000; seen++) {
    const node = pending.shift() as { type?: unknown; text?: unknown; content?: unknown } | null

    if (node === null || typeof node !== 'object') continue

    if (node.type === 'text' && typeof node.text === 'string') out.push(node.text)

    if (node.type === 'paragraph' && out.length > 0) out.push(' / ')

    if (Array.isArray(node.content)) pending.unshift(...node.content)
  }

  return out.join('').replace(/( \/ )+/gu, ' / ').replace(/^ \/ | \/ $/gu, '')
}

const kind_names: Record<string, string> = {
  text: 'texts',
  geo: 'boxes',
  note: 'notes',
  arrow: 'arrows',
  line: 'lines',
  draw: 'hand drawings',
  highlight: 'highlights',
  image: 'pictures',
  video: 'videos',
  frame: 'frames',
  group: 'groups',
}

function counts_of(shapes: readonly SceneRecord[]): string {
  const counts = new Map<string, number>()

  for (const shape of shapes) {
    const kind = kind_names[shape.type ?? ''] ?? 'other shapes'
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }

  const parts = [...counts].sort((a, b) => b[1] - a[1]).map(([kind, n]) => `${n} ${kind}`)
  return shapes.length === 0 ? 'empty' : `${shapes.length} shapes: ${parts.join(', ')}`
}

// The brief: short enough to read at the start of every request that needs it, and cut where
// it would not be, so a board of any size costs an agent the same. Every page is named; its
// regions say where things are, and their words share what room is left.
export function brief_text(input: BriefInput, now: Date): string {
  const pages = pages_seen(input.records)
  const agents = input.agents.length > 0 ? input.agents.join(', ') : 'none'
  const head = [
    `# ${input.board}: the board now`,
    '',
    `Written by the board at ${now.toISOString().slice(0, 16)}Z; read it again for the latest.`,
    `${pages.length} page${pages.length === 1 ? '' : 's'}. Agents on it: ${agents}.`,
    '',
  ].join('\n')
  const chat = chat_section(input.chat)
  const headings = pages.map((page) => `## Page "${page.name}" (${page.id}): ${page.counts}`)
  const room = brief_chars_max - head.length - chat.length - headings.join('\n\n').length - 64
  const share = Math.floor(Math.max(0, room) / Math.max(1, pages.length))
  const body = pages.map((page, index) => `${headings[index]}\n${regions_section(page, share)}`)
  return cut([head, ...body, chat].join('\n').trim(), brief_chars_max)
}

// A page's regions, each with the area it takes and as many of its words as fit its share.
// The area is what whiteboard-render and whiteboard-scene take, to look closer at that region.
export const regions_heading =
  'Its regions, each "x,y,w,h (shapes)" and then its words. Look closer with --area=x,y,w,h:'

function regions_section(page: PageSeen, share: number): string {
  if (page.regions.length === 0) return ''

  const room = Math.max(0, share - regions_heading.length - 24)
  const each = Math.floor(room / page.regions.length)
  const lines = page.regions.map((region) => {
    const head = `- ${area_text(region.box)} (${region.ids.length})`
    return `${head}${region_words(region.words.slice(0, page_words_max), each - head.length - 16)}`
  })
  return `${regions_heading}\n${lines.join('\n')}\n`
}

// Whole words only, and how many were left out.
function region_words(words: readonly string[], room: number): string {
  const kept: string[] = []
  let used = 0

  for (const word of words) {
    if (used + word.length + 3 > room) break

    kept.push(word)
    used += word.length + 3
  }

  const more = words.length - kept.length
  const tail = more > 0 ? `${kept.length > 0 ? ' · ' : ''}… ${more} more` : ''
  return kept.length + more === 0 ? '' : `: ${kept.join(' · ')}${tail}`
}

function chat_section(chat: readonly ChatLine[]): string {
  const recent = [...chat].sort((a, b) => a.at_ms - b.at_ms).slice(-chat_lines_max)

  if (recent.length === 0) return ''

  const lines = recent.map(({ who, text }) => `- ${who}: ${cut_line(text, chat_line_chars_max)}`)
  return ['## Latest in the chat, oldest first', ...lines, ''].join('\n')
}

function cut_line(text: string, chars_max: number): string {
  const line = text.replace(/\s+/gu, ' ').trim()
  return line.length > chars_max ? `${line.slice(0, chars_max)}…` : line
}

function cut(text: string, chars_max: number): string {
  if (text.length <= chars_max) return text

  const kept = text.slice(0, chars_max)
  return `${kept.slice(0, Math.max(0, kept.lastIndexOf('\n')))}\n- … cut short\n`
}

type ChatItemSeen = {
  claim?: { label: string }
  text?: string | null
  heard?: string
  reply?: string | null
  created_at_ms?: number
  answered_at_ms?: number | null
}
type ChatMessageSeen = { author?: { label: string }; text?: string; created_at_ms?: number }

// The chat as plain lines with who said each: the person's messages, the answers under them,
// and what agents said unasked.
export function chat_lines(
  items: readonly ChatItemSeen[],
  messages: readonly ChatMessageSeen[],
): ChatLine[] {
  const lines: ChatLine[] = []

  for (const item of items) {
    const at_ms = item.created_at_ms ?? 0
    const said = (item.heard ?? item.text ?? '').trim()
    lines.push({ who: 'Person', text: said === '' ? '(a drawing)' : said, at_ms })

    if (typeof item.reply === 'string' && item.claim !== undefined) {
      lines.push({ who: item.claim.label, text: item.reply, at_ms: item.answered_at_ms ?? at_ms })
    }
  }

  for (const message of messages) {
    if (message.author === undefined || typeof message.text !== 'string') continue

    lines.push({ who: message.author.label, text: message.text, at_ms: message.created_at_ms ?? 0 })
  }

  return lines
}
