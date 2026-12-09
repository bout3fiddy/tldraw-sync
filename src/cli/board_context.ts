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

export const brief_chars_max = 8000
const page_words_max = 40
const word_chars_max = 140
const chat_lines_max = 12
const chat_line_chars_max = 300
const folder_name_chars_max = 60
const note_chars_max = 2000
const agents_chars_max = 8000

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
  const cleaned = name
    .replace(/[/\\:\0]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^\.+/u, '')
    .slice(0, folder_name_chars_max)
    .trim()
  return cleaned === '' ? 'Untitled' : cleaned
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
  const created = found === null

  if (found === null) fs.mkdirSync(wanted, { recursive: true, mode: 0o700 })
  else if (found !== wanted && !fs.existsSync(wanted)) fs.renameSync(found, wanted)

  const folder = found !== null && fs.existsSync(found) ? found : wanted
  fs.mkdirSync(path.join(folder, 'pages'), { recursive: true, mode: 0o700 })
  file_ensure(path.join(folder, 'AGENTS.md'), agents_template(name ?? session))
  file_ensure(path.join(folder, 'CLAUDE.md'), '@AGENTS.md\n')

  if (created && code_of_new !== null) fs.symlinkSync(code_of_new, path.join(folder, 'code'))

  parts_ensure(home)
  readme_ensure(home)
  return { folder, code: code_of(folder), created }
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
    'What this board is for, what has been decided on it, and how its people like things done.',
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
  props?: Record<string, unknown>
}

export type ChatLine = { who: string; text: string; at_ms: number }

export type BriefInput = {
  board: string
  records: readonly SceneRecord[]
  agents: readonly string[]
  chat: readonly ChatLine[]
}

export type PageSeen = { id: string; name: string; words: string[]; counts: string }

// Each page, with its words in reading order, top to bottom and left to right, and how many
// shapes of each kind it holds.
export function pages_seen(records: readonly SceneRecord[]): PageSeen[] {
  const by_id = new Map(records.map((record) => [record.id, record]))
  const pages = records.filter((record) => record.typeName === 'page')
  const shapes = records.filter((record) => record.typeName === 'shape')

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
// it would not be, so a board of any size costs an agent the same. Every page is named; the
// words share what room is left.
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
  const body = pages.map((page, index) => `${headings[index]}\n${words_section(page, share)}`)
  return cut([head, ...body, chat].join('\n').trim(), brief_chars_max)
}

// A page's words, as many as fit its share, whole lines only.
function words_section(page: PageSeen, share: number): string {
  if (page.words.length === 0) return ''

  const lines = ['Its words, top to bottom:']
  let used = lines[0]!.length

  for (const words of page.words.slice(0, page_words_max)) {
    const line = `- ${words}`

    if (used + line.length + 1 > share - 24) break

    lines.push(line)
    used += line.length + 1
  }

  const more = page.words.length - (lines.length - 1)

  if (lines.length === 1) return `(${page.words.length} lines of words: read the scene for them)\n`

  if (more > 0) lines.push(`- … and ${more} more`)

  return `${lines.join('\n')}\n`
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
