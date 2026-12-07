// Tries a board script on this Mac before it goes on the board (`shared/board_script.ts`). The
// drawing is a scene file with an edit file laid over it as written, the program is one the
// agent hands over, and the person's touches are a list of when and what. The program runs in
// the harness a screen runs it in (`client/script_sandbox.ts`), each request read by the same
// checks and limits, on a clock this run keeps: seconds of the program pass in well under one,
// and the same files give the same calls.
//
// Nothing stands between the program and this Mac. The context it runs in has no network, files
// or modules, but that is no wall: so a script found in the scene, which may be anyone's, is
// never run here. Only the source in the agent's own edit file, or a file it names, is.

import vm from 'node:vm'
import { parseArgs } from 'node:util'
import { createTLSchema, toRichText } from '@tldraw/tlschema'
import '../shared/card_geo' // the card is a geo value the schema here reads
import { assert } from '../shared/assert'
import { shape_extent, type Extent } from '../shared/board_block'
import {
  budget_full,
  budget_spend,
  points_keyed,
  script_edit_refused,
  script_meta,
  script_read,
  script_request_read,
  script_scene_shapes_max,
  script_source_bytes_max,
  type Drag,
  type SceneShape,
  type ScriptEdit,
  type ScriptRequest,
} from '../shared/board_script'
import { native_edit_bytes_max } from '../shared/native_scene'
import { script_program } from '../client/script_sandbox'
import { failure, outcome_print, success, type Outcome, type OutputMode } from './output'
import { file_read_bounded } from './proposal_reader'
import { edit_defaults_load, edit_filled } from '../server/native_edit_fill'
import type { RoomView, SceneRecord } from '../server/native_room_view'
import { scene_request_parse } from '../server/native_scene_request'

type Json = Record<string, any>

export const try_seconds_default = 5
export const try_seconds_max = 60
const frame_ms = 1000 / 60

// As a screen waits for a change to settle before it tells a script the scene, and holds the
// words of so many shapes at once.
const scene_settle_ms = 60
const labels_max = 64

// One call into the program may take this long, in the Mac's own time, and a run this many
// turns of timers, frames, touches and answers. A program past either is stopped, as one that
// never pauses holds up its worker for good.
const entry_ms_max = 2000
const turns_max = 200_000
const waiting_max = 10_000
const touches_max = 1000
const lineage_depth_max = 64
const scene_file_bytes_max = 64 * 1024 * 1024
const touches_file_bytes_max = 1024 * 1024

// What is listed of a run. Past these, calls are counted and not listed.
export const try_calls_listed_max = 1000
const refused_listed_max = 100
const logs_listed_max = 200
const listed_length_max = 1000

export type Touch = { readonly at: number; readonly tap?: string; readonly drag?: Drag }
type Entry = Record<string, unknown> & { readonly ms: number }
type Answer = { ok: boolean; reason?: string }

export type Tried = {
  readonly calls: Entry[]
  readonly calls_unlisted: number
  readonly refused: Entry[]
  readonly errors: Entry[]
  readonly logs: Entry[]
  readonly summary: {
    readonly seconds: number
    readonly calls: Record<string, number>
    readonly poses_per_second: number
    readonly edits: { readonly kept: number; readonly refused: number }
    readonly refused: number
    readonly ended: 'end' | 'failed' | null
  }
}

const number_of = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0

// The words of a shape, as a screen reads them: its rich text as plain lines, or a frame's name.
function text_of(shape: Json): string {
  const props = shape.props !== null && typeof shape.props === 'object' ? shape.props : {}
  const plain = (node: Json | null, depth: number): string => {
    if (depth > 16 || node === null || typeof node !== 'object') return ''

    if (node.type === 'text') return typeof node.text === 'string' ? node.text : ''

    if (node.type === 'hardBreak') return '\n'

    const parts: Json[] = Array.isArray(node.content) ? node.content : []
    const blocks = parts.some((part) => part?.type !== 'text' && part?.type !== 'hardBreak')
    return parts.map((part) => plain(part, depth + 1)).join(blocks ? '\n' : '')
  }

  if (props.richText !== undefined) return plain(props.richText, 0)

  return typeof props.name === 'string' ? props.name : ''
}

// Words an agent wrote plainly as props.text, kept as the rich text the board keeps them as.
function worded(record: Json): Json {
  const props = record.props

  if (record.typeName !== 'shape' || props === null || typeof props !== 'object') return record

  if (typeof props.text !== 'string' || props.richText !== undefined) return record

  const { text, ...rest } = props
  return { ...record, props: { ...rest, richText: toRichText(text) } }
}

// The drawing as the program's screen has it: its records by id, in the order they came.
export class Drawing {
  private minted = 0

  constructor(
    readonly records: Map<string, Json>,
    readonly page: string,
  ) {
    assert(page.startsWith('page:'), 'a drawing is a page of shapes')
  }

  // The page a shape is on, through the groups it is in, or null.
  static page_of(records: ReadonlyMap<string, Json>, id: string): string | null {
    let at = records.get(id)

    for (let depth = 0; depth < lineage_depth_max && at?.typeName === 'shape'; depth += 1) {
      const parent = String(at.parentId)

      if (parent.startsWith('page:')) return parent

      at = records.get(parent)
    }

    return null
  }

  // A shape and each shape it is in, outward.
  lineage(id: string): string[] {
    const found: string[] = []
    let at = this.records.get(id)

    while (at?.typeName === 'shape' && found.length < lineage_depth_max) {
      found.push(String(at.id))
      at = this.records.get(at.parentId)
    }

    return found
  }

  // Whether a shape is on the page and shown: not hidden, nor in a group that is.
  shown(id: string, hidden: ReadonlySet<string>): boolean {
    const lineage = this.lineage(id)
    const on_page = Drawing.page_of(this.records, id) === this.page
    return on_page && !lineage.some((held) => hidden.has(held))
  }

  // The shapes of the page, as a script is told them (`client/board_scripts.ts`).
  scene(hidden: ReadonlySet<string>): SceneShape[] {
    const on_page = [...this.records.values()].filter(
      (record) => record.typeName === 'shape' && this.shown(record.id, new Set()),
    )
    const children = new Map<string, Json[]>()

    for (const shape of on_page) {
      children.set(shape.parentId, [...(children.get(shape.parentId) ?? []), shape])
    }

    return on_page.slice(0, script_scene_shapes_max).map((shape) => {
      const box = extent_of(shape, children, { x: 0, y: 0 }, 0)
      return {
        id: String(shape.id),
        type: String(shape.type),
        parent: String(shape.parentId),
        x: number_of(shape.x),
        y: number_of(shape.y),
        w: Math.round(box.right - box.left),
        h: Math.round(box.bottom - box.top),
        rotation: number_of(shape.rotation),
        text: text_of(shape),
        shown: this.shown(shape.id, hidden),
        meta: script_meta(shape.meta),
      }
    })
  }

  // Makes an edit a script asked for, whole or not at all, as a screen does (`edit_apply`).
  apply(edit: ScriptEdit): Answer {
    const targets = [...edit.update.map((change) => change.id), ...edit.remove]
    const editable = (id: string) => {
      const shape = this.records.get(id)
      return shape?.typeName === 'shape' && shape.isLocked !== true && !script_read(shape.meta)
    }

    if (!targets.every(editable)) return { ok: false, reason: script_edit_refused.shapes }

    // Props are checked by tldraw's schema before anything is made, as a screen checks them.
    const changed = edit.update.map(({ id, text, props: laid, ...placed }): Json => {
      const shape = this.records.get(id)!
      const given = Object.entries(placed).filter(([, value]) => value !== undefined)
      const words = text !== undefined && 'richText' in (shape.props ?? {})
      const props = {
        ...shape.props,
        ...(laid && points_keyed(laid)),
        ...(words && { richText: toRichText(text) }),
      }
      return { ...shape, ...Object.fromEntries(given), props }
    })

    for (const record of changed) {
      if (laid_props_unchanged(record, this.records.get(record.id)!)) continue

      try {
        shape_schema.validate(record)
      } catch (error) {
        const said = String(error instanceof Error ? error.message : error).slice(0, 300)
        return { ok: false, reason: `${script_edit_refused.props}: ${said}` }
      }
    }

    for (const record of changed) this.records.set(record.id, record)

    const removed = new Set(edit.remove)

    for (const id of [...this.records.keys()]) {
      if (this.lineage(id).some((held) => removed.has(held))) this.records.delete(id)
    }

    for (const add of edit.add) this.add(add)

    assert(edit.remove.every((id) => !this.records.has(id)), 'removed')
    return { ok: true }
  }

  private add({ type, x, y, w, h, text }: ScriptEdit['add'][number]): void {
    this.minted += 1
    const id = `shape:script-${this.minted}`
    const sized = type === 'geo' ? { geo: 'rectangle', w: w ?? 120, h: h ?? 80 } : {}
    const props = { ...sized, scale: 1, richText: toRichText(text ?? '') }
    const placed = { parentId: this.page, x, y, rotation: 0, opacity: 1, isLocked: false }
    this.records.set(id, { id, typeName: 'shape', type, ...placed, props, meta: {} })
  }
}

// tldraw's own check of a shape, with the board's card known to it.
const shape_schema = createTLSchema().types.shape
const laid_props_unchanged = (record: Json, held: Json) =>
  record.props === held.props || JSON.stringify(record.props) === JSON.stringify(held.props)

// The box a shape takes from a corner: a group's is all that is in it, and a note's its paper.
// Text is not measured here: its height is a guess from its lines.
function extent_of(
  shape: Json,
  children: ReadonlyMap<string, Json[]>,
  at: { x: number; y: number },
  depth: number,
): Extent {
  const empty = { left: at.x, top: at.y, right: at.x, bottom: at.y }
  const scale = number_of(shape.props?.scale) || 1

  if (shape.type === 'note') {
    const h = (200 + number_of(shape.props?.growY)) * scale
    return { ...empty, right: at.x + 200 * scale, bottom: at.y + h }
  }

  if (shape.type !== 'group' || depth >= lineage_depth_max) return shape_extent(shape, at)

  const inner = (children.get(shape.id) ?? []).map((child) => {
    const corner = { x: at.x + number_of(child.x), y: at.y + number_of(child.y) }
    return extent_of(child, children, corner, depth + 1)
  })
  return inner.reduce(
    (all, one) => ({
      left: Math.min(all.left, one.left),
      top: Math.min(all.top, one.top),
      right: Math.max(all.right, one.right),
      bottom: Math.max(all.bottom, one.bottom),
    }),
    inner[0] ?? empty,
  )
}

// What could not be done, said in a few words, for a request the checks refused.
function why_refused(sent: unknown): string {
  const kind = (sent as { kind?: unknown } | null)?.kind
  const reasons: Record<string, string> = {
    pose: 'a pose is {id, x, y, rotation, scale, opacity} within bounds, at most 256 at once',
    hide: 'ids are shape ids, at most 256',
    look: 'ids are shape ids, and a line is a whole number from 1',
    label: 'a label is for a shape id, at most 200 characters, or null',
    choose: 'a control and a value, each words',
    tone: 'a tone is hz 20 to 20000, at 0 to 600, for 0.01 to 30, gain 0 to 1, and a known wave',
    edit: 'an edit is {update, remove, add}, 1 to 64 changes in all, each as the help says',
  }
  const alike = kind === 'show' || kind === 'grab' ? 'hide' : String(kind)
  return reasons[alike] ?? 'there is no such call'
}

// A value as it is listed: itself if it is small, and otherwise the start of its JSON.
function listed(value: unknown): unknown {
  const json = JSON.stringify(value) ?? String(value)
  return json.length <= listed_length_max ? value : `${json.slice(0, listed_length_max)}…`
}

const message_of = (error: unknown) =>
  String((error as { message?: unknown } | null)?.message ?? error)

type Task = { readonly ms: number; readonly order: number; readonly run: () => void }

const earlier = (a: Task, b: Task) => a.ms < b.ms || (a.ms === b.ms && a.order < b.order)

// What waits to happen, soonest first, and in the order it was asked for at one time.
class Tasks {
  private readonly heap: Task[] = []

  get size(): number {
    return this.heap.length
  }

  peek(): Task | undefined {
    return this.heap[0]
  }

  push(task: Task): void {
    const heap = this.heap
    heap.push(task)

    for (let at = heap.length - 1; at > 0; ) {
      const up = (at - 1) >> 1

      if (!earlier(heap[at]!, heap[up]!)) break

      ;[heap[at], heap[up]] = [heap[up]!, heap[at]!]
      at = up
    }
  }

  pop(): Task | undefined {
    const heap = this.heap
    const first = heap[0]
    const last = heap.pop()

    if (heap.length === 0 || last === undefined) return first

    heap[0] = last

    for (let at = 0; ; ) {
      const [left, right] = [2 * at + 1, 2 * at + 2]
      let soonest = at

      if (left < heap.length && earlier(heap[left]!, heap[soonest]!)) soonest = left

      if (right < heap.length && earlier(heap[right]!, heap[soonest]!)) soonest = right

      if (soonest === at) return first

      ;[heap[at], heap[soonest]] = [heap[soonest]!, heap[at]!]
      at = soonest
    }
  }
}

const turn = () => new Promise<void>((done) => setImmediate(done))
const enter_script = new vm.Script('__enter()')

// One program, run once against a drawing.
class Run {
  now_ms = 0
  private ended: 'end' | 'failed' | null = null
  private order = 0
  private handle_last = 0
  private nesting = 0
  private frame_due = false
  private scene_wanted = 0
  private readonly tasks = new Tasks()
  private readonly live = new Set<number>()
  private readonly frames = new Map<number, (ms: number) => unknown>()
  private readonly hidden = new Set<string>()
  private readonly labels = new Set<string>()
  private grabs: ReadonlySet<string> = new Set()
  private budget = budget_full(0)
  private listener: ((event: object) => unknown) | null = null
  private pending: (() => unknown) | null = null
  private readonly context: vm.Context
  private readonly inside: (json: string) => unknown
  private readonly counts = new Map<string, number>()
  private readonly listed = { calls: [] as Entry[], refused: [] as Entry[], logs: [] as Entry[] }
  private readonly errors: Entry[] = []
  private readonly tally = { unlisted: 0, refused: 0, kept: 0, unkept: 0 }

  constructor(private readonly drawing: Drawing) {
    this.context = vm.createContext(this.globals())
    this.inside = vm.runInContext('JSON.parse', this.context) as (json: string) => unknown
    const clock = '{ const begun = Date.now(); Date.now = () => begun + performance.now() }'
    vm.runInContext(clock, this.context)
  }

  // What a worker offers the program, with this run's clock in place of the Mac's.
  private globals(): Json {
    const later = (repeat: boolean) => (callback: unknown, delay: unknown, ...rest: unknown[]) =>
      this.timer(callback, Number(delay) || 0, rest, repeat)
    const clear = (handle: unknown) => void this.live.delete(Number(handle))
    const said = (...words: unknown[]) => this.logged(words)
    const globals: Json = {
      postMessage: (message: unknown) => this.sent(structuredClone(message)),
      addEventListener: (type: unknown, listener: unknown) => {
        if (type === 'message' && typeof listener === 'function') this.listener = listener as never
      },
      setTimeout: later(false),
      setInterval: later(true),
      clearTimeout: clear,
      clearInterval: clear,
      requestAnimationFrame: (callback: unknown) => this.frame(callback),
      cancelAnimationFrame: (handle: unknown) => void this.frames.delete(Number(handle)),
      performance: Object.freeze({ now: () => this.now_ms }),
      console: Object.freeze({ log: said, info: said, warn: said, error: said, debug: said }),
      __enter: () => this.pending?.(),
    }
    globals.self = globals
    return globals
  }

  private stopped(): boolean {
    return this.ended !== null
  }

  private at(ms: number, run: () => void): void {
    assert(ms >= this.now_ms, 'nothing is done in the past')
    this.order += 1
    this.tasks.push({ ms, order: this.order, run })
  }

  // Calls into the program, as a worker's turn does, for at most `entry_ms_max` of the Mac's
  // time. What a timer or a frame gives back, the program's own promise, fails it if it fails.
  private enter(call: () => unknown): void {
    if (this.stopped()) return

    this.pending = call

    try {
      const timeout = entry_ms_max
      const done = enter_script.runInContext(this.context, { timeout }) as { then?: unknown }

      if (typeof done?.then === 'function') {
        ;(done as Promise<unknown>).then(undefined, (error) => this.fail(message_of(error)))
      }
    } catch (error) {
      this.fail(message_of(error))
    } finally {
      this.pending = null
    }
  }

  private fail(message: string): void {
    if (this.stopped()) return

    const request = script_request_read({ kind: 'failed', message })
    assert(request?.kind === 'failed', 'a failure is always heard')
    this.heard(request)
  }

  private timer(callback: unknown, delay_ms: number, rest: unknown[], repeat: boolean): number {
    this.handle_last += 1
    const handle = this.handle_last

    // A string is code to evaluate, which no screen allows a script.
    if (typeof callback !== 'function') return handle

    if (this.live.size >= waiting_max) {
      this.fail(`more than ${waiting_max} timers waiting`)
      return handle
    }

    this.live.add(handle)
    this.timer_set(handle, () => callback(...rest), delay_ms, repeat, this.nesting + 1)
    return handle
  }

  // As a browser does, a timer set by a timer set by … five deep waits at least 4 ms.
  private timer_set(
    handle: number,
    call: () => unknown,
    delay_ms: number,
    repeat: boolean,
    nesting: number,
  ): void {
    const wait_ms = nesting > 5 && delay_ms < 4 ? 4 : Math.max(0, delay_ms)
    this.at(this.now_ms + wait_ms, () => {
      if (!this.live.has(handle)) return

      if (repeat) this.timer_set(handle, call, delay_ms, repeat, nesting + 1)
      else this.live.delete(handle)

      this.nesting = nesting
      this.enter(call)
      this.nesting = 0
    })
  }

  private frame(callback: unknown): number {
    this.handle_last += 1

    if (typeof callback !== 'function') throw new TypeError('requestAnimationFrame: a function')

    if (this.frames.size >= waiting_max) this.fail(`more than ${waiting_max} frames waiting`)
    else this.frames.set(this.handle_last, callback as (ms: number) => unknown)

    if (!this.frame_due) {
      this.frame_due = true
      this.at((Math.floor(this.now_ms / frame_ms + 1e-9) + 1) * frame_ms, () => {
        this.frame_due = false
        const due = [...this.frames.values()]
        this.frames.clear()

        for (const call of due) this.enter(() => call(this.now_ms))
      })
    }

    return this.handle_last
  }

  private logged(words: unknown[]): void {
    const said = (word: unknown) => {
      try {
        return typeof word === 'string' ? word : (JSON.stringify(word) ?? String(word))
      } catch {
        return String(word)
      }
    }
    const text = words.map(said).join(' ').slice(0, listed_length_max)

    if (this.listed.logs.length < logs_listed_max) {
      this.listed.logs.push({ ms: Math.round(this.now_ms), text })
    }
  }

  // Tells the program something, as the page's message reaches its worker: as its own data.
  private tell(message: object): void {
    const listener = this.listener

    const data = () => this.inside(JSON.stringify(message))

    if (listener !== null) this.enter(() => listener({ data: data() }))
  }

  private scene_tell(): void {
    this.tell({ kind: 'event', name: 'scene', detail: this.drawing.scene(this.hidden) })
  }

  // What the program sent. A screen reads it with `script_request_read`, and so does this.
  private sent(message: unknown): void {
    if (this.stopped() || (message as { kind?: unknown } | null)?.kind === 'ready') return

    const request = script_request_read(message)

    if (request === null) return this.refuse({ sent: listed(message), why: why_refused(message) })

    this.heard(request)
  }

  private refuse(entry: Record<string, unknown>): void {
    this.tally.refused += 1

    if (this.listed.refused.length < refused_listed_max) {
      this.listed.refused.push({ ms: Math.round(this.now_ms), ...entry })
    }
  }

  // Does what a screen does with a request (`BoardScripts.heard`), here.
  private heard(request: ScriptRequest): void {
    const entry: Record<string, unknown> = { ...request }

    if (request.kind === 'failed') {
      this.errors.push({ ms: Math.round(this.now_ms), message: request.message })
      this.ended = 'failed'
      return
    }

    if (request.kind === 'end') this.ended = 'end'
    else if (request.kind === 'hide') request.ids.forEach((id) => this.hidden.add(id))
    else if (request.kind === 'show') request.ids.forEach((id) => this.hidden.delete(id))
    else if (request.kind === 'grab') this.grabs = new Set(request.ids)
    else if (request.kind === 'label') {
      if (request.text === null) this.labels.delete(request.id)
      else if (this.labels.size < labels_max) this.labels.add(request.id)
      else return this.refuse({ sent: request, why: `at most ${labels_max} labels at once` })
    } else if (request.kind === 'edit') {
      const result = this.edit(request.edit)
      entry.result = result
      this.at(this.now_ms, () => this.tell({ kind: 'answer', call: request.call, result }))
    }

    this.called(entry)
  }

  private called(entry: Record<string, unknown>): void {
    const kind = String(entry.kind)
    this.counts.set(kind, (this.counts.get(kind) ?? 0) + 1)

    if (this.listed.calls.length < try_calls_listed_max) {
      this.listed.calls.push({ ms: Math.round(this.now_ms), ...entry })
    } else {
      this.tally.unlisted += 1
    }
  }

  private edit(edit: ScriptEdit): Answer {
    const budget = budget_spend(this.budget, this.now_ms)

    if (budget === null) {
      this.tally.unkept += 1
      return { ok: false, reason: script_edit_refused.rate }
    }

    this.budget = budget
    const result = this.drawing.apply(edit)

    if (!result.ok) {
      this.tally.unkept += 1
      return result
    }

    // A screen tells the scene once changes have settled, so a run of edits is told once.
    this.tally.kept += 1
    this.scene_wanted += 1
    const wanted = this.scene_wanted
    this.at(this.now_ms + scene_settle_ms, () => {
      if (wanted === this.scene_wanted) this.scene_tell()
    })
    return result
  }

  // A touch reaches what a finger could reach on the screen: a tap any shape that is shown, and
  // a drag only what the program grabs, or a shape in it.
  private touch(touch: Touch): void {
    const { tap, drag } = touch
    const id = tap ?? drag?.id ?? ''

    if (!this.drawing.shown(id, this.hidden)) {
      return this.refuse({ touch, why: 'no shape of that id is shown on the page' })
    }

    if (tap !== undefined) return this.tell({ kind: 'event', name: 'tap', detail: { id: tap } })

    const held = this.drawing.lineage(id).find((inner) => this.grabs.has(inner))

    if (drag === undefined || held === undefined) {
      return this.refuse({ touch, why: 'not grabbed: a finger drags only what board.grab names' })
    }

    this.tell({ kind: 'event', name: 'drag', detail: { ...drag, id: held } })
  }

  async go(source: string, touches: readonly Touch[], end_ms: number): Promise<void> {
    assert(end_ms > 0 && end_ms <= try_seconds_max * 1000, 'a run is bounded in time')
    let program: vm.Script

    try {
      program = new vm.Script(script_program(source), { filename: 'script.js' })
    } catch (error) {
      return this.fail(message_of(error))
    }

    try {
      program.runInContext(this.context, { timeout: entry_ms_max })
    } catch (error) {
      return this.fail(message_of(error))
    }

    this.at(0, () => this.scene_tell())

    for (const touch of touches) this.at(touch.at * 1000, () => this.touch(touch))

    for (let turns = 0; !this.stopped(); turns += 1) {
      await turn()
      const next = this.tasks.peek()

      if (this.stopped() || next === undefined || next.ms > end_ms) break

      if (turns >= turns_max) return this.fail(`more than ${turns_max} timers, frames and touches`)

      this.tasks.pop()
      this.now_ms = next.ms
      next.run()
    }

    if (!this.stopped()) this.now_ms = end_ms
  }

  tried(): Tried {
    const seconds = this.now_ms / 1000
    const poses = this.counts.get('pose') ?? 0
    return {
      calls: this.listed.calls,
      calls_unlisted: this.tally.unlisted,
      refused: this.listed.refused,
      errors: this.errors,
      logs: this.listed.logs,
      summary: {
        seconds: Math.round(seconds * 1000) / 1000,
        calls: Object.fromEntries(this.counts),
        poses_per_second: seconds > 0 ? Math.round((poses / seconds) * 10) / 10 : 0,
        edits: { kept: this.tally.kept, refused: this.tally.unkept },
        refused: this.tally.refused,
        ended: this.ended,
      },
    }
  }
}

// Runs a program against a drawing for some seconds of its own clock, with the person's touches.
export async function script_try(
  drawing: Drawing,
  source: string,
  touches: readonly Touch[],
  seconds: number,
): Promise<Tried> {
  assert(seconds > 0 && seconds <= try_seconds_max, 'a try is bounded in time')
  assert(touches.length <= touches_max, 'a try has a bounded number of touches')
  const run = new Run(drawing)
  await run.go(source, touches, seconds * 1000)
  return run.tried()
}

type Read<T> = { readonly value: T } | { readonly problem: string }

function json_read(file: string, bytes_max: number, what: string): Read<unknown> {
  const read = file_read_bounded(file, bytes_max)

  if (read.kind === 'too_large') return { problem: `Keep the ${what} to ${bytes_max} bytes.` }

  if (read.kind === 'unreadable') return { problem: `The ${what} cannot be read.` }

  try {
    return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(read.bytes)) }
  } catch {
    return { problem: `The ${what} is not JSON.` }
  }
}

const is_record = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && typeof (value as Json).id === 'string'

// The scene's records with the edit laid over them as the board would write it, or what is
// wrong. The edit is read and filled by the board's own code (`native_edit_fill.ts`): what an
// add leaves out takes tldraw's default, an update keeps what it does not name, and only the
// placeholder ids stay as written.
async function records_laid(scene: unknown, edit: Json | null): Promise<Read<Map<string, Json>>> {
  const records = (scene as Json | null)?.records

  if (!Array.isArray(records)) {
    return { problem: 'The scene file has no records: give the file whiteboard-scene wrote.' }
  }

  const held = new Map(records.filter(is_record).map((record) => [record.id, worded(record)]))

  if (edit === null) return { value: held }

  const parsed = scene_request_parse(edit)

  if (!parsed.ok) {
    return { problem: `whiteboard-edit would refuse the edit file: ${parsed.errors.join('; ')}.` }
  }

  const { request } = parsed
  const documents = new Map(
    [...held].map(([id, state]) => [id, { state: state as SceneRecord, lastChangedClock: 0 }]),
  )
  const view: RoomView = {
    room_epoch: 'script-try',
    clock: 0,
    document_clock: 0,
    documents,
    tombstones: new Map(),
  }
  const filled = edit_filled(view, request, await edit_defaults_load())

  for (const { id } of request.deletes) {
    if (!held.delete(id)) return { problem: `The edit deletes ${id}, not in the scene.` }
  }

  for (const { record } of filled.updates) {
    if (!held.has(record.id)) return { problem: `The edit updates ${record.id}, not in the scene.` }

    held.set(record.id, worded(record as Json))
  }

  for (const record of filled.adds) held.set(record.id, worded(record as Json))

  assert(held.size <= records.length + request.adds.length, 'an edit adds only its adds')
  return { value: held }
}

// The program to run: the source the agent wrote, in its edit file or a file of its own. Never
// a script that is only in the scene.
function source_read(edit: Json | null, shape: string, file: string | undefined): Read<string> {
  const written = [...(edit?.adds ?? []), ...(edit?.updates ?? []).map((u: Json) => u?.record)]
  const carried = written.find((record) => is_record(record) && record.id === shape)
  let source = script_read(carried?.meta)?.source

  if (file !== undefined) {
    const read = file_read_bounded(file, script_source_bytes_max)

    if (read.kind !== 'read') {
      return { problem: `--source is a file of at most ${script_source_bytes_max} bytes.` }
    }

    source = new TextDecoder('utf-8').decode(read.bytes)
  }

  if (source === undefined) {
    const why = "a script in the scene file may be anyone's, and is not run here"
    return { problem: `${shape} carries no script in the edit file. Give it, or --source: ${why}.` }
  }

  return script_read({ script: { source } }) === null
    ? { problem: 'The program is empty.' }
    : { value: source }
}

const phases = ['start', 'move', 'end', 'cancel']

function touch_valid(value: unknown, seconds: number): value is Touch {
  const touch = value as Json | null
  const drag = touch?.drag as Json | null | undefined
  const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n)

  if (touch === null || typeof touch !== 'object' || !finite(touch.at)) return false

  if (touch.at < 0 || touch.at > seconds || Object.keys(touch).length !== 2) return false

  if (typeof touch.tap === 'string') return true

  return (
    drag !== null &&
    typeof drag === 'object' &&
    typeof drag.id === 'string' &&
    phases.includes(drag.phase) &&
    finite(drag.x) &&
    finite(drag.y)
  )
}

function touches_read(file: string | undefined, seconds: number): Read<Touch[]> {
  if (file === undefined) return { value: [] }

  const read = json_read(file, touches_file_bytes_max, 'touches file')

  if ('problem' in read) return read

  const list = read.value

  if (!Array.isArray(list) || list.length > touches_max) {
    return { problem: `The touches file is a list of at most ${touches_max}.` }
  }

  const wrong = list.findIndex((touch) => !touch_valid(touch, seconds))

  if (wrong >= 0) {
    const shapes = `{"at": s, "tap": id} or {"at": s, "drag": {id, phase, x, y}}`
    return { problem: `Touch ${wrong + 1} is not ${shapes}, at 0 to ${seconds} s.` }
  }

  return { value: list as Touch[] }
}

type Asked = {
  scene?: string
  edit?: string
  shape?: string
  source?: string
  touches?: string
  seconds?: string
}

type Given = { drawing: Drawing; source: string; touches: Touch[]; seconds: number }

// The files an agent gave, read and checked, or what is wrong with them.
async function given_read(asked: Asked): Promise<Read<Given>> {
  const seconds = asked.seconds === undefined ? try_seconds_default : Number(asked.seconds)

  if (!(seconds > 0 && seconds <= try_seconds_max)) {
    return { problem: `--seconds is more than 0 and at most ${try_seconds_max}.` }
  }

  if (asked.scene === undefined || asked.shape === undefined) {
    return { problem: 'Name the scene with --scene <file> and the script shape with --shape <id>.' }
  }

  const scene = json_read(asked.scene, scene_file_bytes_max, 'scene file')
  const edit = asked.edit && json_read(asked.edit, native_edit_bytes_max, 'edit file')

  if ('problem' in scene) return scene

  if (edit && 'problem' in edit) return edit

  const written = edit ? (edit.value as Json | null) : null
  const laid = await records_laid(scene.value, written)
  const source = source_read(written, asked.shape, asked.source)
  const touches = touches_read(asked.touches, seconds)

  if ('problem' in laid) return laid

  if ('problem' in source) return source

  if ('problem' in touches) return touches

  const page = Drawing.page_of(laid.value, asked.shape)

  if (page === null) return { problem: `${asked.shape} is no shape on a page of the drawing.` }

  // The program goes on its shape, so a script's edit of that shape is refused here too.
  const shape = laid.value.get(asked.shape)!
  const meta = { ...shape.meta, script: { source: source.value } }
  laid.value.set(asked.shape, { ...shape, meta })
  const drawing = new Drawing(laid.value, page)
  return { value: { drawing, source: source.value, touches: touches.value, seconds } }
}

const try_help = 'tldraw-sync script-try --help'

export async function script_try_main(args: string[]): Promise<number> {
  const mode: OutputMode = args.includes('--json')
    ? 'json'
    : args.includes('--quiet') || args.includes('-q')
      ? 'quiet'
      : 'human'
  const text = { type: 'string' } as const
  const flag = { type: 'boolean' } as const
  const options = {
    scene: text, edit: text, shape: text, source: text, touches: text, seconds: text,
    json: flag, quiet: { ...flag, short: 'q' }, help: { ...flag, short: 'h' },
  } as const
  let asked: Asked

  try {
    asked = parseArgs({ args, options, allowPositionals: false, strict: true }).values
  } catch (error) {
    return outcome_print(usage(message_of(error).replace(/\.?$/, '.')), mode)
  }

  const given = await given_read(asked)

  if ('problem' in given) return outcome_print(usage(given.problem), mode)

  const { drawing, source, touches, seconds } = given.value
  const tried = await script_try(drawing, source, touches, seconds)
  return outcome_print(tried_outcome(tried, args), mode)
}

function tried_outcome(tried: Tried, args: readonly string[]): Outcome {
  const { summary } = tried
  const kinds = Object.entries(summary.calls).map(([kind, count]) => `${kind} ${count}`)
  const ending = { end: ' It called board.end().', failed: '', none: '' }[summary.ended ?? 'none']
  const human =
    `Ran ${summary.seconds} s: ${kinds.join(', ') || 'no calls'}; ` +
    `${summary.poses_per_second} poses a second, ${summary.edits.kept} edits kept, ` +
    `${summary.refused} refused.${ending}`
  const data = { ...tried }

  if (summary.ended !== 'failed') {
    return success('script_tried', human, String(tried.calls.length), data)
  }

  const threw = String(tried.errors[0]?.message ?? 'an error').replace(/\.?$/, '.')
  const again = { action: 'run' as const, command: `tldraw-sync script-try ${args.join(' ')}` }
  return failure('script_threw', `The program threw: ${threw}`, again, 1, data)
}

function usage(message: string): Outcome {
  return failure('usage_error', message, { action: 'fix_usage', command: try_help })
}
