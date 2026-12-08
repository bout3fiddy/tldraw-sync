// Show a range of a file on the board as a block of real text, by rule and with no model: read
// the file, take the lines, and add one text shape under what the scene holds, through the
// same guarded edit as any other. What may be shown is decided here, before the board is
// asked anything: a regular file of text, within bounds, whose name is not a secret's.

import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import {
  block_rows_default,
  block_rows_max,
  block_rows_min,
  rows_valid,
  window_rows,
} from '../shared/block_window'
import {
  block_label_length_max,
  block_language,
  block_languages,
  block_lines_max,
  block_place,
  block_shape,
  block_text,
  block_title,
  type Block,
} from '../shared/board_block'
import { board_query } from '../shared/board_session'
import { native_route_edit, native_route_scene, sequence_valid } from '../shared/native_scene'
import { page_id_pattern } from '../shared/take'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import { api_request } from './board_client'
import type { Options } from './commands'
import { digest, refusal } from './native_commands'
import { failure, success, type Outcome } from './output'
import { file_read_bounded } from './proposal_reader'
import { binding_headers } from './whiteboard_scope'

const show_help = 'tldraw-sync whiteboard-show --help'

// The whole file is read to count its lines, so the file itself is bounded too.
export const show_file_bytes_max = 4 * 1024 * 1024

const secret_folders = ['.ssh', '.aws', '.gnupg']
const secret_names = /^(\.env.*|.*\.(binding|key|pem)|id_(rsa|dsa|ecdsa|ed25519).*)$/i

// Whether a path is named as a secret is: an environment file, a binding, a key, or anything
// in a folder of credentials.
export function secret_named(file: string): boolean {
  const parts = file.split(/[\\/]+/).filter((part) => part !== '')
  const base = parts.at(-1) ?? ''
  assert(parts.every((part) => part.length > 0), 'a path is read by its parts')
  return secret_names.test(base) || parts.some((part) => secret_folders.includes(part))
}

// `12-40` or `12`: the first and last line, counted from 1. Null when it is neither.
export function lines_range(flag: string): { from: number; to: number } | null {
  const match = /^(\d{1,8})(?:-(\d{1,8}))?$/.exec(flag.trim())

  if (match === null) return null

  const from = Number(match[1])
  const to = Number(match[2] ?? match[1])
  assert(Number.isSafeInteger(from) && Number.isSafeInteger(to), 'eight digits are a number')
  return from >= 1 && to >= from ? { from, to } : null
}

// How many lines the window of a block of `lines_count` shows, or null for all of them, or the
// rule the flag broke. Unasked, a range longer than the default window is seen through it.
export function show_rows(flag: string | undefined, lines_count: number): number | null | string {
  const asked = flag === undefined ? block_rows_default : /^\d{1,3}$/.test(flag) ? Number(flag) : -1
  assert(lines_count >= 1, 'a block has a line')

  if (asked === 0) return null

  if (!rows_valid(asked)) {
    return `Give --rows as ${block_rows_min} to ${block_rows_max} lines in view, or 0 for all.`
  }

  return window_rows(asked, lines_count)
}

// What the block's head calls the file: its path from the folder the command runs in, or its
// bare name when it lies outside, so no home folder is written on a shared board.
export function show_label(file: string, cwd: string): string {
  const relative = path.relative(cwd, path.resolve(cwd, file))
  const inside = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  const label = inside ? relative.split(path.sep).join('/') : path.basename(file)
  assert(label.length > 0, 'a file has a name')
  const fits = label.length <= block_label_length_max
  return fits ? label : `…${label.slice(1 - block_label_length_max)}`
}

type Source = { lines: readonly string[]; block: Block }

// The lines to show and what they are, or the rule that refuses them. Nothing is sent.
export function show_source(options: Options, cwd: string): Source | string {
  const { file, lines: lines_flag, language: language_flag, rows } = options
  const range = lines_flag === undefined ? null : lines_range(lines_flag)

  if (!file) return 'Name the file with --file <path>.'

  if (lines_flag !== undefined && range === null) return 'Give --lines as <from>-<to>, from 1.'

  const language = language_flag?.toLowerCase() ?? block_language(file)

  if (language !== null && !block_languages.some((known) => known === language)) {
    return `--language is one of: ${block_languages.join(' ')}. Leave it out for plain text.`
  }

  const stat = fs.statSync(file, { throwIfNoEntry: false })

  if (stat === undefined || !stat.isFile()) return 'Not shown: it is not a regular file.'

  if (secret_named(path.resolve(cwd, file)) || secret_named(fs.realpathSync(file))) {
    return 'Not shown: it is named as a secret is (.env, binding, key, pem, id_rsa, .ssh, .aws).'
  }

  const read = file_read_bounded(file, show_file_bytes_max)

  if (read.kind === 'too_large') return `Not shown: the file is over ${show_file_bytes_max} bytes.`

  if (read.kind === 'unreadable') return 'Not shown: the file cannot be read.'

  return source_decoded(read.bytes, range, { language, label: show_label(file, cwd) }, rows)
}

function source_decoded(
  bytes: Uint8Array,
  range: { from: number; to: number } | null,
  named: Pick<Block, 'language' | 'label'>,
  rows_flag: string | undefined,
): Source | string {
  let text: string

  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return 'Not shown: it is not UTF-8 text.'
  }

  const taken = block_text(text, range?.from ?? null, range?.to ?? null)

  if (!taken.ok) return `Not shown: ${taken.problem.replace(/^./, (c) => c.toLowerCase())}`

  const rows = show_rows(rows_flag, taken.lines.length)

  if (typeof rows === 'string') return rows

  assert(taken.lines.length <= block_lines_max, 'a block holds a bounded count of lines')
  assert(rows === null || rows < taken.lines.length, 'a window is smaller than its lines')
  return { lines: taken.lines, block: { ...named, first: taken.first, rows } }
}

const coordinate = (flag: string | undefined): number | null => {
  const value = flag === undefined || flag.trim() === '' ? Number.NaN : Number(flag)
  return Number.isFinite(value) && Math.abs(value) <= 1e7 ? value : null
}

const usage = (message: string): Outcome =>
  failure('usage_error', message, { action: 'fix_usage', command: show_help })

const invalid_reply = () =>
  failure('invalid_response', 'Unexpected response from the board.', {
    action: 'ask_human',
    message: 'Upgrade the Mac board and the CLI together.',
  })

export async function show_block(port: number, binding: Binding, options: Options) {
  const source = show_source(options, process.cwd())
  const placed = options.x !== undefined || options.y !== undefined
  const at = { x: coordinate(options.x), y: coordinate(options.y) }

  if (typeof source === 'string') return usage(source)

  if (placed && (at.x === null || at.y === null)) {
    return usage('Give --x and --y together, as numbers on the page.')
  }

  if (options.page !== undefined && !page_id_pattern.test(options.page)) {
    return usage('Give --page <page:id>, such as the page a request was sent from.')
  }

  const route = (name: string) => `${whiteboard_path}${name}?${board_query(binding.session)}`
  const headers = binding_headers(binding)
  const read = await api_request(port, route(native_route_scene), null, headers)

  if (read.kind !== 'answer' || read.status !== 200) return refusal(read, show_help)

  const { session, base_sequence, records } = read.body

  if (session !== binding.session || !sequence_valid(base_sequence) || !Array.isArray(records)) {
    return invalid_reply()
  }

  // The scene read here is the base of the edit: had the board moved on since, the edit is
  // refused as stale and nothing is written.
  const found = block_place(records, source.block.first + source.lines.length - 1, options.page)
  const place = { ...found, x: at.x ?? found.x, y: at.y ?? found.y }
  const shape = block_shape(source.lines, source.block, place)
  const edit = { base_sequence, adds: [shape], updates: [], deletes: [] }
  const request_id = `show-${digest(new TextEncoder().encode(JSON.stringify(edit)))}`
  const body = JSON.stringify({ ...edit, request_id })
  const written = await api_request(port, route(native_route_edit), body, headers)

  if (written.kind !== 'answer' || written.status !== 200) return refusal(written, show_help)

  return shown(written.body, binding, source, { x: place.x, y: place.y, request_id })
}

function shown(
  body: Record<string, unknown>,
  binding: Binding,
  source: Source,
  sent: { x: number; y: number; request_id: string },
): Outcome {
  const minted = Array.isArray(body.minted) ? (body.minted[0] as { id?: unknown }) : undefined
  const id = minted?.id
  const taken = body.result === 'written' || body.result === 'replayed'

  if (body.session !== binding.session || !taken || typeof id !== 'string') return invalid_reply()

  const { lines, block } = source
  const title = block_title(block, lines.length)
  assert(id.startsWith('shape:'), 'a block is a shape')
  return success('block_shown', `Showing ${title} as ${id}.`, id, {
    session: binding.session,
    shape: id,
    sequence: body.sequence,
    label: block.label,
    language: block.language,
    first: block.first,
    last: block.first + lines.length - 1,
    rows: block.rows,
    x: sent.x,
    y: sent.y,
    request_id: sent.request_id,
  })
}
