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
// Any touch on the shape that carries a script starts it, or on any part of it: on a group, the
// script is that of the whole drawing. A tap on empty paper stops it.
//
//   board.on('tap', ({ id }) => …)       a finger tap on a shape
//   board.on('scene', (shapes) => …)     the shapes now, and again whenever they change
//   board.on('drag', ({ id, phase, x, y }) => …)  a finger dragged from a shape it grabs
//   board.grab(ids)                      the shapes a finger can drag, on this screen only
//   board.pose([{ id, x, y, rotation, scale, opacity }])  how shapes are shown, on this screen
//   board.hide(ids)  board.show(ids)     on this screen only
//   board.label(id, text)                words beside a shape, on this screen only; null clears
//   board.look(ids, line)                glide this screen's view to these shapes, or to a
//                                        line of the one block of code named
//   board.choose(control, value)         set one of the drawing's view controls, on this screen
//   board.edit({ update, remove, add })  change the shared drawing, as one step Undo takes back
//   board.tone({ hz, at, for, gain, wave })  sound one pitch, on this screen only
//   board.hush()                         silence this script's tones
//   board.end()                          stop this script, as the person's stop does
//
// `script_api` below is that list as agents are told it, and a test holds the worker to it.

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
export const script_poses_max = 256
export const script_text_length_max = 2000
export const script_scene_shapes_max = 2000

// A shape's meta, as a script is told it, is at most this many bytes of JSON: its keys are kept
// in order while they fit, and the rest are left out. So a scene of many shapes stays bounded.
export const script_meta_bytes_max = 2048

// A pose stretches a shape at most this many times, either way.
export const script_scale_max = 1000

// Why an edit a script asked for was not made, as the script is answered.
export const script_edit_refused = {
  shapes: 'a shape is missing, locked or a script',
  rate: 'too many edits: wait and try again',
  screen: 'this screen does not edit',
  props: 'props tldraw refuses',
} as const

// The props one change of an edit may set, as compact JSON. Words go as text.
export const script_props_bytes_max = 16 * 1024

// A tone is one pitch a person can hear, begun within ten minutes and at most half a minute
// long. A script holds a bounded number waiting or sounding; more are not taken.
export const script_tone_hz_min = 20
export const script_tone_hz_max = 20000
export const script_tone_at_max = 600
export const script_tone_for_min = 0.01
export const script_tone_for_max = 30
export const script_tones_max = 256
export const script_waves = ['sine', 'square', 'triangle', 'sawtooth'] as const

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
  // Any of the shape's own props, as the scene has them, over those it has. A line's points
  // may be a list of {x, y}.
  readonly props?: Readonly<Record<string, unknown>>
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

// How a shape is shown on one screen, in the terms of an edit. What it leaves out is as the
// drawing has it, so one that gives only an id puts the shape back. A scale is about the corner
// the shape turns about, along the shape's own sides; an opacity is of what the drawing shows.
export type Pose = {
  readonly id: string
  readonly x?: number
  readonly y?: number
  readonly rotation?: number
  readonly scale?: number | { readonly x: number; readonly y: number }
  readonly opacity?: number
}

// Whether a pose puts its shape back as the drawing has it.
export function pose_back(pose: Pose): boolean {
  const { x, y, rotation, scale, opacity } = pose
  assert(typeof pose.id === 'string', 'a pose names a shape')
  assert(opacity === undefined || (opacity >= 0 && opacity <= 1), 'a pose is read before use')
  return [x, y, rotation, scale, opacity].every((value) => value === undefined)
}

// A shape as a script is told it. x, y, rotation and parent are those an edit sets; w and h are
// the box it takes on the page; meta is the shape's own, without its script.
export type SceneShape = {
  readonly id: string
  readonly type: string
  readonly parent: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly rotation: number
  readonly text: string
  readonly shown: boolean
  readonly meta: Readonly<Record<string, unknown>>
}

const byte_length = (text: string) => new TextEncoder().encode(text).length

// A shape's meta as a script is told it: all but the script, in at most
// `script_meta_bytes_max` bytes. A key that does not fit is left out, and those after it are
// still given if they fit.
export function script_meta(meta: unknown): Record<string, unknown> {
  const held = meta !== null && typeof meta === 'object' && !Array.isArray(meta) ? meta : {}
  const told: Record<string, unknown> = {}
  let bytes = 2

  for (const [key, value] of Object.entries(held)) {
    if (key === script_key) continue

    const json = JSON.stringify(value)
    const entry = json === undefined ? null : byte_length(JSON.stringify(key) + json) + 2

    if (entry === null || bytes + entry > script_meta_bytes_max) continue

    told[key] = JSON.parse(json)
    bytes += entry
  }

  assert(bytes <= script_meta_bytes_max, 'a meta told is bounded')
  assert(!(script_key in told), 'a script is not told its own text')
  return told
}

// A finger on a shape the script grabs: the shape, and where the finger is, in the terms of that
// shape's own x and y: on the page, or in the group the shape is in. It ends with a lift, or is
// cancelled when the canvas takes it, for a second finger or the Pencil.
export type Drag = {
  readonly id: string
  readonly phase: 'start' | 'move' | 'end' | 'cancel'
  readonly x: number
  readonly y: number
}

// One pitch: how high, how many seconds from now it begins, how many it lasts, how loud.
export type Tone = {
  readonly hz: number
  readonly at: number
  readonly for: number
  readonly gain: number
  readonly wave: (typeof script_waves)[number]
}

// What a script asks of the page. `call` numbers an edit, so its answer finds its promise.
export type ScriptRequest =
  | { readonly kind: 'tone'; readonly tone: Tone }
  | { readonly kind: 'hush' | 'end' }
  | { readonly kind: 'hide' | 'show' | 'grab'; readonly ids: readonly string[] }
  | { readonly kind: 'look'; readonly ids: readonly string[]; readonly line?: number }
  | { readonly kind: 'pose'; readonly poses: readonly Pose[] }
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

  if (!keys_only(change, ['id', 'x', 'y', 'rotation', 'opacity', 'text', 'props'])) return false

  return (
    ids_valid([change.id], 1) &&
    within(change.x, -1e7, 1e7) &&
    within(change.y, -1e7, 1e7) &&
    within(change.rotation, -1e3, 1e3) &&
    within(change.opacity, 0, 1) &&
    (change.text === undefined || words(change.text)) &&
    (change.props === undefined || props_valid(change.props))
  )
}

// Plain JSON of a bounded size, with no words in it: those go as text, kept as tldraw keeps them.
function props_valid(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false

  if ('text' in value || 'richText' in value) return false

  let bytes = Infinity

  try {
    bytes = new TextEncoder().encode(JSON.stringify(value)).length
  } catch {
    return false
  }

  return bytes <= script_props_bytes_max
}

// A line's points given as a list of {x, y}, keyed as tldraw keeps them: a0 to az, then b00 on.
// Anything else is left as given, for tldraw's schema to take or refuse.
export function points_keyed(props: Readonly<Record<string, unknown>>) {
  const points = props['points']

  if (!Array.isArray(points) || points.length === 0 || points.length > 62 * 62) return props

  const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
  const key = (n: number) =>
    points.length <= 62 ? `a${digits[n]}` : `b${digits[Math.floor(n / 62)]}${digits[n % 62]}`
  const keyed = points.map((point, n) => {
    const { x, y } = (point ?? {}) as { x?: unknown; y?: unknown }
    return [key(n), { id: key(n), index: key(n), x, y }] as const
  })
  assert(keyed.length === points.length, 'every point has its key')
  return { ...props, points: Object.fromEntries(keyed) }
}

const stretch = (value: unknown) => within(value, -script_scale_max, script_scale_max)

function scale_valid(value: unknown): boolean {
  const sides = value as { x?: unknown; y?: unknown } | null
  assert(script_scale_max >= 1, 'a pose may stretch a shape')

  if (value === undefined || typeof value === 'number') return stretch(value)

  if (sides === null || typeof sides !== 'object' || !keys_only(sides, ['x', 'y'])) return false

  return finite(sides.x) && finite(sides.y) && stretch(sides.x) && stretch(sides.y)
}

function pose_valid(value: unknown): value is Pose {
  const pose = value as Pose | null
  assert(script_poses_max <= script_ids_max, 'a script poses no more shapes than it may name')
  assert(value !== undefined, 'a pose to check is given')

  if (pose === null || typeof pose !== 'object') return false

  if (!keys_only(pose, ['id', 'x', 'y', 'rotation', 'scale', 'opacity'])) return false

  const placed = change_valid({ id: pose.id, x: pose.x, y: pose.y, rotation: pose.rotation })
  return placed && scale_valid(pose.scale) && within(pose.opacity, 0, 1)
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

// The tone a script asked for, with what it left out filled in, or null. Nothing is bent to
// fit: a pitch out of hearing or a length out of bounds is refused, not played as another.
export function script_tone_read(value: unknown): Tone | null {
  const asked = value as Partial<Tone> | null
  assert(script_tone_for_min < script_tone_for_max, 'a tone has a length')

  if (asked === null || typeof asked !== 'object' || Array.isArray(asked)) return null

  if (!keys_only(asked, ['hz', 'at', 'for', 'gain', 'wave'])) return null

  const { hz, at = 0, gain = 0.5, wave = 'sine' } = asked
  const length = asked.for ?? 0.25
  const valid =
    finite(hz) &&
    hz >= script_tone_hz_min &&
    hz <= script_tone_hz_max &&
    within(at, 0, script_tone_at_max) &&
    within(length, script_tone_for_min, script_tone_for_max) &&
    within(gain, 0, 1) &&
    script_waves.includes(wave)
  return valid ? { hz, at, for: length, gain, wave } : null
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

  const { kind, ids, id, text, control, value: chosen, call, edit, message, poses } = sent

  if (kind === 'hide' || kind === 'show' || kind === 'grab') {
    return ids_valid(ids, script_ids_max) ? { kind, ids } : null
  }

  if (kind === 'look') {
    const { line } = sent
    const at = line === undefined || (Number.isSafeInteger(line) && within(line, 1, 1e7))
    const read = ids_valid(ids, script_ids_max) && at
    return !read ? null : line === undefined ? { kind, ids } : { kind, ids, line: line as number }
  }

  if (kind === 'pose') {
    const listed = Array.isArray(poses) && poses.length <= script_poses_max
    return listed && poses.every(pose_valid) ? { kind, poses } : null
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

  if (kind === 'hush' || kind === 'end') return { kind }

  if (kind === 'tone') {
    const tone = script_tone_read(sent.tone)
    return tone === null ? null : { kind, tone }
  }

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

// What a script hears and does, as an agent is told it: the help is written from these rows
// and from nothing else. `names` are what the worker must offer for the row to be true.
const told = (call: string, ...says: string[]) =>
  [call.padEnd(36) + (says[0] ?? ''), ...says.slice(1).map((line) => ' '.repeat(36) + line)]
    .map((line) => line.trimEnd())
    .join('\n')
const heard = '[{id, type, parent, x, y, w, h,'
const pitch = `hz ${script_tone_hz_min} to ${script_tone_hz_max}`

type Row = { readonly names: readonly string[]; readonly help: string }

export const script_api: readonly Row[] = [
  {
    names: ['on:scene'],
    help: told(
      "board.on('scene', (shapes) => {})",
      `now and on every change: ${heard}`,
      "rotation, text, shown, meta}]. x, y and rotation are those an",
      "edit sets, in the terms of the shape's parent: the page, or the",
      "group it is in. w, h are the shape's own size, before it turns:",
      "a line drawn along its x axis from 0, 0 is w long. meta is the",
      `shape's own, without its script, in at most ${script_meta_bytes_max} bytes: a key`,
      'that does not fit is left out',
    ),
  },
  {
    names: ['on:tap'],
    help: told("board.on('tap', ({id}) => {})", 'a finger tap on a shape (a click on the Mac)'),
  },
  {
    names: ['on:drag', 'grab'],
    help: told(
      'board.grab(ids)',
      'these shapes can be dragged there, in place of those before',
      "board.on('drag', ({id, phase, x, y}) => {})",
      'a finger on one of them, or the hand on the Mac: x, y is where,',
      "in the terms of that shape's x, y, its parent's; phase start,",
      'move, end, or cancel when the person pinches or writes instead.',
      'A still press starts and ends at one place, and is a tap as well',
    ),
  },
  {
    names: ['pose'],
    help: told(
      'board.pose([{id, x, y, rotation, scale, opacity}])',
      '',
      'show shapes so, on that screen only, as often as it draws.',
      'Nothing is saved. A pose ends with {id} alone, when the script',
      "stops, and when an edit saves that shape's place. x, y, in its",
      "parent's terms as the scene's are, is the corner a shape turns",
      'about and grows from. scale is a number, or {x, y} to stretch',
      "along the shape's own sides; opacity, 0 to 1, is of what the",
      'drawing shows. A finger finds a shape where and as it is shown',
    ),
  },
  {
    names: ['hide', 'show'],
    help: told('board.hide(ids)  board.show(ids)', 'on that screen only'),
  },
  {
    names: ['label'],
    help: told('board.label(id, text)', 'words under a shape, on that screen only; null clears'),
  },
  {
    names: ['look'],
    help: told(
      'board.look(ids, line)',
      "glide that screen's view to these shapes; with a line, to",
      'that line of the one block of code named, scrolled into sight',
    ),
  },
  {
    names: ['choose'],
    help: told('board.choose(control, value)', 'set a view control on that screen'),
  },
  {
    names: ['edit'],
    help:
      'await board.edit({update: [{id, x, y, rotation, opacity, text, props}], remove: [ids],\n' +
      "                  add: [{type: 'geo'|'text'|'note', x, y, w, h, text}]})\n" +
      told(
        '',
        "props, any of the shape's own as the scene file has them,",
        "over its own: color, w, h, dash, a line's points as a list",
        'of {x, y}. tldraw checks them: one it refuses makes nothing',
      ),
  },
  {
    names: ['tone'],
    help: told(
      'board.tone({hz, at, for, gain, wave})',
      '',
      `one pitch on that screen. ${pitch}; at, seconds`,
      `from now (0); for, seconds long (0.25, at most ${script_tone_for_max});`,
      `gain 0 to 1 (0.5); wave ${script_waves.join(', ')}`,
    ),
  },
  { names: ['hush'], help: told('board.hush()', "silence this script's tones") },
  { names: ['end'], help: told('board.end()', "stop this script, as the person's stop does") },
]
