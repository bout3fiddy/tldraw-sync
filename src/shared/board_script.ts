// A script an agent gives a board, so its drawing can behave: answer taps, run on a timer,
// show and hide, move and rewrite shapes. A script is the text of a JavaScript program kept on
// one shape, in its meta under `script_key`. So it is seen on the canvas, travels with the
// scene, and is added, changed, erased and undone as that shape is.
//
// A script is never run by the board, and never by a page until the person at that page starts
// it, by its content: a changed script is a new script. It runs apart from the page, with no
// network, storage or document, and reaches the board only by the messages below
// (`src/client/script_sandbox.ts`). What it asks is checked here before anything is done.
//
//   board.on('tap', ({ id }) => …)       a finger tap on a shape
//   board.on('scene', (shapes) => …)     the shapes now, and again whenever they change
//   board.hide(ids)  board.show(ids)     on this screen only
//   board.label(id, text)                words beside a shape, on this screen only; null clears
//   board.look(ids)                      move this screen's view to these shapes
//   board.choose(control, value)         set one of the drawing's view controls, on this screen
//   board.edit({ update, remove, add })  change the shared drawing, as one step Undo takes back

import { assert } from './assert'
import { document_hash } from './document_hash'

export const script_key = 'script'
export const script_source_bytes_max = 48 * 1024

// One edit changes a bounded number of shapes, and a script a bounded number of edits a
// second: a loop that runs away is refused, not obeyed.
export const script_edit_changes_max = 64
export const script_edits_burst_max = 20
export const script_edits_per_second = 10
export const script_ids_max = 256
export const script_text_length_max = 2000
export const script_scene_shapes_max = 2000

export type Script = { readonly source: string; readonly hash: string }

const id_pattern = /^shape:[\w.-]{1,128}$/
const add_types = ['geo', 'text', 'note'] as const

// The script a shape carries, or null. Anything else under the key is no script.
export function script_read(meta: unknown): Script | null {
  const held = meta !== null && typeof meta === 'object' ? (meta as Record<string, unknown>) : {}
  const value = held[script_key] as { source?: unknown } | null | undefined
  const source = value !== null && typeof value === 'object' ? value.source : undefined

  if (typeof source !== 'string' || source.trim() === '') return null

  if (new TextEncoder().encode(source).length > script_source_bytes_max) return null

  const hash = document_hash([{ id: 'script', typeName: 'script', source } as never])
  assert(hash.length > 0, 'a script is known by its content')
  assert(source.length <= script_source_bytes_max, 'a script that is read is bounded')
  return { source, hash }
}

export type ShapeChange = {
  readonly id: string
  readonly x?: number
  readonly y?: number
  readonly rotation?: number
  readonly opacity?: number
  readonly text?: string
}
export type ShapeAdd = {
  readonly type: (typeof add_types)[number]
  readonly x: number
  readonly y: number
  readonly w?: number
  readonly h?: number
  readonly text?: string
}
export type ScriptEdit = {
  readonly update: readonly ShapeChange[]
  readonly remove: readonly string[]
  readonly add: readonly ShapeAdd[]
}

// What a script asks of the page. `call` numbers an edit, so its answer finds its promise.
export type ScriptRequest =
  | { readonly kind: 'hide' | 'show' | 'look'; readonly ids: readonly string[] }
  | { readonly kind: 'label'; readonly id: string; readonly text: string | null }
  | { readonly kind: 'choose'; readonly control: string; readonly value: string }
  | { readonly kind: 'edit'; readonly call: number; readonly edit: ScriptEdit }
  | { readonly kind: 'failed'; readonly message: string }

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e7
const within = (value: unknown, low: number, high: number): boolean =>
  value === undefined || (finite(value) && value >= low && value <= high)
const words = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= script_text_length_max
const ids_valid = (value: unknown, max: number): value is string[] =>
  Array.isArray(value) &&
  value.length <= max &&
  value.every((id) => typeof id === 'string' && id_pattern.test(id))
const keys_only = (value: object, allowed: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowed.includes(key))

function change_valid(value: unknown): value is ShapeChange {
  const change = value as ShapeChange | null
  assert(value !== undefined, 'a change to check is given')

  if (change === null || typeof change !== 'object') return false

  if (!keys_only(change, ['id', 'x', 'y', 'rotation', 'opacity', 'text'])) return false

  return (
    ids_valid([change.id], 1) &&
    within(change.x, -1e7, 1e7) &&
    within(change.y, -1e7, 1e7) &&
    within(change.rotation, -1e3, 1e3) &&
    within(change.opacity, 0, 1) &&
    (change.text === undefined || words(change.text))
  )
}

function add_valid(value: unknown): value is ShapeAdd {
  const add = value as ShapeAdd | null
  assert(value !== undefined, 'a shape to add is given')

  if (add === null || typeof add !== 'object') return false

  if (!keys_only(add, ['type', 'x', 'y', 'w', 'h', 'text'])) return false

  return (
    add_types.includes(add.type) &&
    finite(add.x) &&
    finite(add.y) &&
    within(add.w, 1, 1e4) &&
    within(add.h, 1, 1e4) &&
    (add.text === undefined || words(add.text))
  )
}

// The edit a script asked for, whole and within bounds, or null.
export function script_edit_read(value: unknown): ScriptEdit | null {
  const asked = value as Partial<ScriptEdit> | null
  assert(script_edit_changes_max <= script_ids_max, 'an edit names a bounded number of shapes')

  if (asked === null || typeof asked !== 'object' || Array.isArray(asked)) return null

  if (!keys_only(asked, ['update', 'remove', 'add'])) return null

  const update = asked.update ?? []
  const remove = asked.remove ?? []
  const add = asked.add ?? []

  if (!Array.isArray(update) || !Array.isArray(add) || !ids_valid(remove, script_ids_max)) {
    return null
  }

  const count = update.length + remove.length + add.length

  if (count === 0 || count > script_edit_changes_max) return null

  if (!update.every(change_valid) || !add.every(add_valid)) return null

  const touched = [...update.map((change) => change.id), ...remove]
  assert(touched.length <= script_edit_changes_max, 'an edit is bounded')
  return new Set(touched).size === touched.length ? { update, remove, add } : null
}

// What a script sent, as a request the page understands, or null for anything else.
export function script_request_read(value: unknown): ScriptRequest | null {
  const sent = value as Record<string, unknown> | null
  assert(script_text_length_max >= 200, 'a label fits in the words a script may send')
  assert(value !== undefined, 'a message to read is given')

  if (sent === null || typeof sent !== 'object') return null

  const { kind, ids, id, text, control, value: chosen, call, edit, message } = sent

  if (kind === 'hide' || kind === 'show' || kind === 'look') {
    return ids_valid(ids, script_ids_max) ? { kind, ids } : null
  }

  if (kind === 'label') {
    const valid = ids_valid([id], 1) && (text === null || (words(text) && text.length <= 200))
    return valid ? { kind, id: id as string, text: text as string | null } : null
  }

  if (kind === 'choose') {
    return typeof control === 'string' && typeof chosen === 'string' && control.length <= 40
      ? { kind, control, value: chosen.slice(0, 40) }
      : null
  }

  if (kind === 'failed') return { kind, message: String(message).slice(0, 200) }

  const read = kind === 'edit' && Number.isSafeInteger(call) ? script_edit_read(edit) : null
  return read === null ? null : { kind: 'edit', call: call as number, edit: read }
}

// How many edits a script may make now: a bucket that fills at a steady rate.
export type Budget = { readonly tokens: number; readonly at_ms: number }

export function budget_full(now_ms: number): Budget {
  assert(Number.isFinite(now_ms), 'time is a number')
  assert(script_edits_burst_max >= 1, 'a script may make an edit')
  return { tokens: script_edits_burst_max, at_ms: now_ms }
}

// The budget after one more edit is asked for, or null when the script must be refused.
export function budget_spend(budget: Budget, now_ms: number): Budget | null {
  assert(Number.isFinite(now_ms), 'time is a number')
  const earned = (Math.max(0, now_ms - budget.at_ms) / 1000) * script_edits_per_second
  const tokens = Math.min(script_edits_burst_max, budget.tokens + earned)
  assert(tokens >= 0 && tokens <= script_edits_burst_max, 'the bucket is bounded')
  return tokens < 1 ? null : { tokens: tokens - 1, at_ms: now_ms }
}
