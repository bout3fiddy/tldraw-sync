// One Undo and one Redo on the iPad for the person's edits and the agent's revisions together,
// newest first. The person's edits stay in tldraw's own history. An agent revision arrives
// from the board, already saved, with a marker in the document's meta (`native_scene.ts`); it
// is placed against the editor's scene history, not its selection or other local UI. An open
// stroke that continues unchanged past the revision is one later step. Check local diffs
// against the records here; the board checks a revision revert against its journal and room.
// A queued tap waits for both persistence and the matching room marker.
//
// A page that was away places every revision it missed from the trail the board writes with
// each marker, in the board's order and where they arrived: above everything drawn so far, as
// a live revision is. A step another page took back or brought back moves between Undo and
// Redo here as it did there. The board still decides each revert against the records it touched.
//
// Where the order cannot be known, Undo and Redo stop rather than guess, and say so when it
// happens, not at the next tap: a revision the board refuses to take back, more missed than
// the board retains, or a held step taken back out of turn ends the history below it. A step
// of the person's that the agent's revision came after is then not undone.

import {
  atom,
  isEqual,
  TLDOCUMENT_ID,
  type Atom,
  type Editor,
  type RecordsDiff,
  type TLRecord,
} from 'tldraw'
import {
  batch_current,
  history_entries_max,
  history_manager,
  local_batch,
  open_ink,
  scene_changed,
  scene_depth,
  type Direction,
} from './native_local_history'
import { assert } from '../shared/assert'
import { page_write } from './page_generation'
import { board_query } from '../shared/board_session'
import {
  native_marker_read,
  native_route_revert,
  native_trail_max,
  native_trail_read,
  type NativeMarker,
  type NativeTrail,
} from '../shared/native_scene'
import { whiteboard_path } from '../shared/whiteboard'

// `at` is tldraw's undo count when a revision was applied, or its redo count when one was taken
// back: steps above it are newer.
export type NativeStep = { readonly sequence: number; readonly at: number }

export type NativeTimeline = {
  readonly undos: readonly NativeStep[]
  readonly redos: readonly NativeStep[]
  readonly undo_floor: number
  readonly redo_floor: number
  readonly seen: number
  readonly reverting: number | null
}

export type Counts = { readonly undos: number; readonly redos: number }
export type Next = 'agent' | 'person' | 'none'

// The board retains eight revisions; an older one cannot be taken back, so it ends history.
export const native_steps_max = 8

assert(native_trail_max <= native_steps_max, 'every revision a trail names can be held')

// Why history ended at an arrival: more was missed than the trail covers, or a step held
// here, but not the next one, was taken back somewhere else.
export type Interruption = 'missed' | 'out_of_order'

export type Arrival = {
  readonly timeline: NativeTimeline
  readonly interruption: Interruption | null
}

export function timeline_create(seen: number): NativeTimeline {
  assert(Number.isSafeInteger(seen) && seen >= 0, 'a seen sequence is a count')

  const timeline = {
    undos: [],
    redos: [],
    undo_floor: 0,
    redo_floor: 0,
    seen,
    reverting: null,
  }
  assert(timeline.undos.length === 0 && timeline.redos.length === 0, 'history starts empty')
  return timeline
}

export function undo_next(timeline: NativeTimeline, undos: number): Next {
  const top = timeline.undos[timeline.undos.length - 1]
  assert(top === undefined || top.at >= timeline.undo_floor, 'a step lies above the floor')

  if (timeline.reverting !== null) return 'none'

  if (top !== undefined && undos <= top.at) return 'agent'

  return undos > timeline.undo_floor ? 'person' : 'none'
}

export function redo_next(timeline: NativeTimeline, redos: number): Next {
  const top = timeline.redos[timeline.redos.length - 1]
  assert(top === undefined || top.at >= timeline.redo_floor, 'a step lies above the floor')

  if (timeline.reverting !== null) return 'none'

  if (top !== undefined && redos <= top.at) return 'agent'

  return redos > timeline.redo_floor ? 'person' : 'none'
}

// A marker that arrived from the board, with the trail written in the same push when
// revisions before it were missed. Each revision since the last one seen is placed in the
// board's order at the counts of this arrival. History ends here only when that cannot be done.
export function timeline_arrived(
  timeline: NativeTimeline,
  marker: NativeMarker,
  trail: NativeTrail | null,
  counts: Counts,
): Arrival {
  if (marker.sequence <= timeline.seen) return { timeline, interruption: null }

  const arrived_count = marker.sequence - timeline.seen
  const own = marker.reverts !== null && marker.reverts === timeline.reverting

  if (arrived_count === 1 && own) {
    return { timeline: { ...timeline, seen: marker.sequence }, interruption: null }
  }

  const arrived = arrived_count === 1 ? [marker] : (trail ?? []).slice(-arrived_count)

  if (arrived.length !== arrived_count) {
    return { timeline: barrier(timeline, counts, marker.sequence), interruption: 'missed' }
  }

  assert(arrived_count <= native_trail_max, 'a trail covers a bounded number of revisions')
  assert(arrived[0]?.sequence === timeline.seen + 1, 'a trail is unbroken up to its marker')
  let placed = timeline

  for (const revision of arrived) {
    const next = revision_placed(placed, revision, counts)

    if (next === null) {
      const ended = barrier(timeline, counts, marker.sequence)
      return { timeline: ended, interruption: 'out_of_order' }
    }

    placed = next
  }

  assert(placed.seen === marker.sequence, 'every arrived revision was placed')
  return { timeline: placed, interruption: null }
}

// The next revision in the board's order. One that takes back the step on top of Undo or Redo
// was that same tap made on another page, and moves the step as the tap would have here.
// Anything else is a change that has just arrived. Null: it took back a held step out of turn.
function revision_placed(
  timeline: NativeTimeline,
  revision: NativeMarker,
  counts: Counts,
): NativeTimeline | null {
  assert(revision.sequence === timeline.seen + 1, 'revisions are placed in the board’s order')

  const sequence = revision.sequence
  const holds = (step: NativeStep) => step.sequence === revision.reverts

  if (revision.reverts !== null && timeline.undos.some(holds)) {
    if (timeline.undos[timeline.undos.length - 1]?.sequence !== revision.reverts) return null

    const redos = [...timeline.redos, { sequence, at: counts.redos }].slice(-native_steps_max)
    return { ...timeline, undos: timeline.undos.slice(0, -1), redos, seen: sequence }
  }

  if (revision.reverts !== null && timeline.redos.some(holds)) {
    if (timeline.redos[timeline.redos.length - 1]?.sequence !== revision.reverts) return null

    // Brought back elsewhere: what else was undone here can still be redone, as after a Redo.
    return undo_pushed({ ...timeline, redos: timeline.redos.slice(0, -1) }, sequence, counts)
  }

  // A new revision, like a new edit, ends what could be redone before it. So does a revert of
  // a step this page never held or no longer holds: here it is a change like any other.
  const pushed = undo_pushed(timeline, sequence, counts)
  assert(pushed.undos[pushed.undos.length - 1]?.sequence === sequence, 'the revision is on top')
  return { ...pushed, redos: [], redo_floor: counts.redos }
}

// Undo ends below the oldest step kept: the board will not take an older revision back.
function undo_pushed(timeline: NativeTimeline, sequence: number, counts: Counts): NativeTimeline {
  const kept = timeline.undos.slice(Math.max(0, timeline.undos.length + 1 - native_steps_max))
  const dropped = timeline.undos[timeline.undos.length - kept.length - 1]
  const undo_floor = dropped === undefined ? timeline.undo_floor : dropped.at
  const undos = [...kept, { sequence, at: counts.undos }]
  assert(undos.length <= native_steps_max, 'steps are bounded')
  assert(sequence > timeline.seen, 'a placed revision is newer than any seen')
  return { ...timeline, undos, undo_floor, seen: sequence }
}

function barrier(timeline: NativeTimeline, counts: Counts, seen: number): NativeTimeline {
  assert(seen > timeline.seen, 'a barrier follows a newer marker')

  const ended = { ...timeline, undos: [], redos: [], seen }
  assert(counts.undos >= 0 && counts.redos >= 0, 'counts are counts')
  return { ...ended, undo_floor: counts.undos, redo_floor: counts.redos }
}

// The person changed the scene: what was undone can no longer be redone, as in tldraw itself.
export function timeline_edited(timeline: NativeTimeline): NativeTimeline {
  if (timeline.redos.length === 0 && timeline.redo_floor === 0) return timeline

  return { ...timeline, redos: [], redo_floor: 0 }
}

export function timeline_reverting(timeline: NativeTimeline, sequence: number): NativeTimeline {
  assert(timeline.reverting === null, 'one revert at a time')
  assert(sequence >= 1, 'a revert names a revision')
  return { ...timeline, reverting: sequence }
}

// The board took the step back. Place its inverse at the counts captured with the request.
export function timeline_reverted(
  timeline: NativeTimeline,
  direction: 'undo' | 'redo',
  sequence: number,
  counts: Counts,
): NativeTimeline {
  assert(timeline.reverting !== null, 'a revert was asked for')
  assert(sequence > timeline.reverting, 'a revert is a newer revision')

  const from = direction === 'undo' ? timeline.undos : timeline.redos
  const top = from[from.length - 1]
  const rest = from.slice(0, -1)
  const base = { ...timeline, reverting: null }

  // An agent revision landed while this one was being taken back: the order is no longer
  // known, so history ends here, both ways.
  if (top === undefined || top.sequence !== timeline.reverting) {
    const ended = { ...base, undos: [], redos: [] }
    return { ...ended, undo_floor: counts.undos, redo_floor: counts.redos }
  }

  if (direction === 'undo') {
    const redos = [...timeline.redos, { sequence, at: counts.redos }].slice(-native_steps_max)
    return { ...base, undos: rest, redos }
  }

  const undos = [...timeline.undos, { sequence, at: counts.undos }].slice(-native_steps_max)
  return { ...base, redos: rest, undos }
}

// The board will not take `step` back: history ends there, in that direction.
export function timeline_refused(
  timeline: NativeTimeline,
  direction: 'undo' | 'redo',
  counts: Counts,
): NativeTimeline {
  assert(timeline.reverting !== null, 'a refusal answers a revert')
  return timeline_ended({ ...timeline, reverting: null }, direction, counts)
}

// The step on top cannot be taken back: history ends at these counts, in that direction.
export function timeline_ended(
  timeline: NativeTimeline,
  direction: 'undo' | 'redo',
  counts: Counts,
): NativeTimeline {
  assert(counts.undos >= 0 && counts.redos >= 0, 'counts are counts')

  if (direction === 'undo') return { ...timeline, undos: [], undo_floor: counts.undos }

  return { ...timeline, redos: [], redo_floor: counts.redos }
}

// The board keeps its newest revisions only, a revert being one of them like any other, so a
// run of taps moves the steps beneath out of its reach. Whether the step on top is now one it
// has let go: this page can tell from the sequences alone, without asking.
export function step_expired(timeline: NativeTimeline, direction: 'undo' | 'redo'): boolean {
  const steps = direction === 'undo' ? timeline.undos : timeline.redos
  const top = steps[steps.length - 1]
  assert(top === undefined || top.sequence <= timeline.seen, 'a held step has been seen')
  return top !== undefined && top.sequence <= timeline.seen - native_trail_max
}

export function timeline_failed(timeline: NativeTimeline): NativeTimeline {
  assert(timeline.reverting !== null, 'a failure answers a revert')
  return { ...timeline, reverting: null }
}

export type RevertAnswer =
  | { readonly kind: 'reverted'; readonly sequence: number }
  | { readonly kind: 'refused'; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string }

export type Revert = (sequence: number, seen: number) => Promise<RevertAnswer>

// Asks the board to take one revision back. A refusal is final; anything else may be retried.
export function revert_request(session: string): Revert {
  return async (sequence, seen) => {
    assert(Number.isSafeInteger(sequence) && sequence >= 1, 'a revert names one revision')
    let response: Response

    try {
      const route = `${whiteboard_path}${native_route_revert}?${board_query(session)}`
      response = await page_write(route, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sequence, seen }),
      })
    } catch {
      return { kind: 'failed', message: 'The Mac did not answer. Try again.' }
    }

    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>
    const reverted = body?.sequence

    const valid = typeof reverted === 'number' && Number.isSafeInteger(reverted)

    if (response.ok && valid && reverted === seen + 1 && body.reverts === sequence) {
      return { kind: 'reverted', sequence: reverted }
    }

    if (response.status === 409 && body?.code === 'stale_history') {
      return { kind: 'failed', message: 'A newer revision arrived. Check the drawing.' }
    }

    if (response.status === 409 && body?.code === 'revision_expired') {
      return { kind: 'refused', message: 'That change is too old for the board. It stays.' }
    }

    if (response.status === 409 || response.status === 404) {
      return { kind: 'refused', message: 'The agent’s change has changed since. It stays.' }
    }

    return { kind: 'failed', message: 'The Mac could not undo that just now. Try again.' }
  }
}

const expired_notices: Record<Direction, string> = {
  undo: 'That change is too old for the board to take back. Undo ends here.',
  redo: 'That change is too old for the board to bring back. Redo ends here.',
}

const interruption_notices: Record<Interruption, string> = {
  missed: 'Too much changed while this iPad was away. Undo starts again from here.',
  out_of_order: 'An earlier change was taken back elsewhere. Undo starts again from here.',
}

// What an opt-in diagnostic on this device may be told (`undo_log.ts`): the name of what
// happened and counts, never a record, an id or a position. `enabled` is read only at a tap,
// an arrival or an answer from the board, so a diagnostic that is off costs a drawing nothing.
export type HistoryEvent =
  | 'arrival_edit'
  | 'arrival_revert'
  | 'arrival_own'
  | 'arrival_replayed'
  | 'arrival_missed'
  | 'arrival_out_of_order'
  | 'undo'
  | 'redo'
  | 'stepped'
  | 'queued'
  | 'overloaded'
  | 'settled'
  | 'refused'
  | 'failed'
  | 'ended'

export type HistoryState = {
  readonly undo_next: Next | 'limit'
  readonly redo_next: Next | 'limit'
  readonly undo_depth: number | null
  readonly redo_depth: number | null
  readonly undo_floor: number
  readonly redo_floor: number
  readonly undo_count: number
  readonly redo_count: number
  readonly undo_steps: number
  readonly redo_steps: number
  readonly queued: number
  readonly waiting: boolean
}

export type HistoryProbe = {
  readonly enabled: boolean
  record(event: HistoryEvent, state: HistoryState): void
}

function arrival_event(
  marker: NativeMarker,
  arrival: Arrival,
  from: { own: boolean; next: boolean },
): HistoryEvent {
  if (arrival.interruption !== null) return `arrival_${arrival.interruption}`

  if (from.own) return 'arrival_own'

  if (!from.next) return 'arrival_replayed'

  return marker.reverts === null ? 'arrival_edit' : 'arrival_revert'
}

type Interceptable = {
  addHistoryInterceptor(
    fn: (entry: { changes: Changes }, source: 'user' | 'remote') => void,
  ): () => void
}
type Changes = RecordsDiff<TLRecord>
const queued_taps_max = 8
const marker_wait_ms = 10_000
type Methods = Pick<Editor, 'undo' | 'redo' | 'getCanUndo' | 'getCanRedo'>

// Replaces the editor's Undo and Redo, which every button and shortcut calls, with the shared
// history. Returns the uninstall.
export function native_history_install(
  editor: Editor,
  revert: Revert,
  notice: (text: string) => void,
  probe: HistoryProbe | null = null,
): () => void {
  const original: Methods = {
    undo: editor.undo,
    redo: editor.redo,
    getCanUndo: editor.getCanUndo,
    getCanRedo: editor.getCanRedo,
  }
  const history = new NativeHistory(editor, revert, notice, probe)
  const uninstall_interceptor = history.store.addHistoryInterceptor((entry, source) =>
    history.intercept(entry.changes, source),
  )
  const replaced: Methods = {
    undo: () => history.press('undo'),
    redo: () => history.press('redo'),
    getCanUndo: () => history.available('undo'),
    getCanRedo: () => history.available('redo'),
  }
  Object.assign(editor, replaced)
  assert(editor.undo === replaced.undo, 'Undo now runs the shared history')

  return () => {
    uninstall_interceptor()
    history.dispose()
    Object.assign(editor, original)
    assert(editor.undo === original.undo, 'the editor has its own Undo again')
  }
}

class NativeHistory {
  readonly store: Interceptable
  readonly timeline: Atom<NativeTimeline>
  private readonly history: ReturnType<typeof history_manager>
  private readonly queued: Direction[] = []
  private active: { at: Counts; seen: number; edited: boolean } | null = null
  private writing: (NonNullable<ReturnType<typeof open_ink>> & { sequence: number }) | null = null
  private requesting = false
  private applying = false
  private disposed = false
  private confirmed: { direction: Direction; sequence: number } | null = null
  private marker_timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly editor: Editor,
    private readonly revert: Revert,
    private readonly notice: (text: string) => void,
    private readonly probe: HistoryProbe | null,
  ) {
    this.store = editor.store as unknown as Interceptable
    assert(typeof this.store.addHistoryInterceptor === 'function', 'the store has interceptors')

    this.history = history_manager(editor)

    const seen = seen_read(editor.store.get(TLDOCUMENT_ID)?.meta)
    this.timeline = atom('native history', timeline_create(seen))
  }

  counts(): Counts {
    return { undos: this.history.getNumUndos(), redos: this.history.getNumRedos() }
  }

  available(direction: Direction): boolean {
    if (this.timeline.get().reverting !== null) return true

    return this.next(direction) !== 'none'
  }

  private next(direction: Direction): Next | 'limit' {
    const timeline = this.timeline.get()
    const depth = scene_depth(this.history, direction, this.boundary(direction))

    if (depth === null) return 'limit'

    return direction === 'undo' ? undo_next(timeline, depth) : redo_next(timeline, depth)
  }

  private boundary(direction: Direction): number {
    const timeline = this.timeline.get()
    return direction === 'undo'
      ? (timeline.undos.at(-1)?.at ?? timeline.undo_floor)
      : (timeline.redos.at(-1)?.at ?? timeline.redo_floor)
  }

  press(direction: Direction): Editor {
    this.trace(direction)

    if (!this.requesting && !this.active && !this.queued.length) {
      this.step(direction)
      this.trace('stepped')
    } else if (this.queued.length < queued_taps_max) {
      this.queued.push(direction)
      this.trace('queued')
    } else {
      this.notice('Too many pending taps. Wait for the board and try again.')
      this.trace('overloaded')
    }

    return this.editor
  }

  private trace(event: HistoryEvent): void {
    if (this.probe === null || !this.probe.enabled) return

    const timeline = this.timeline.get()
    const counts = this.counts()
    this.probe.record(event, {
      undo_next: this.next('undo'),
      redo_next: this.next('redo'),
      undo_depth: scene_depth(this.history, 'undo', this.boundary('undo')),
      redo_depth: scene_depth(this.history, 'redo', this.boundary('redo')),
      undo_floor: timeline.undo_floor,
      redo_floor: timeline.redo_floor,
      undo_count: counts.undos,
      redo_count: counts.redos,
      undo_steps: timeline.undos.length,
      redo_steps: timeline.redos.length,
      queued: this.queued.length,
      waiting: this.active !== null || this.requesting,
    })
  }

  private step(direction: Direction): void {
    this.expire(direction)
    this.advance(direction)
    this.expire(direction)
  }

  // When the next step is one the board has let go, that direction ends here. It is said as
  // the step comes up, by the arrival or the tap that uncovered it, not by a refusal later.
  private expire(direction: Direction): void {
    const timeline = this.timeline.get()

    if (timeline.reverting !== null || !step_expired(timeline, direction)) return

    if (this.next(direction) !== 'agent') return

    this.timeline.set(timeline_ended(timeline, direction, this.counts()))
    this.notice(expired_notices[direction])
    this.trace('ended')
  }

  private advance(direction: Direction): void {

    // Flush queued pointer events before choosing a history, as Editor.undo itself does.
    this.editor.complete()

    const next = this.next(direction)

    if (next === 'none') return

    if (next === 'agent') {
      void this.agent(direction)
      return
    }

    const floor = this.boundary(direction)

    for (let i = 0; next === 'person' && i < history_entries_max; i++) {
      const batch = local_batch(this.history, direction, floor)

      if (batch === null) break

      if (!batch_current(this.editor, batch, direction)) {
        this.end('This edit has changed since. It stays on the board.')
        return
      }

      const edited = scene_changed(batch)
      this.applying = true

      try {
        this.history[direction]()
      } finally {
        this.applying = false
      }

      if (edited) return
    }

    this.end('No safe stopping point within the history limit. This edit stays.')
  }

  private end(message: string): void {
    const { undos, redos } = this.counts()
    const ended = timeline_create(this.timeline.get().seen)
    this.timeline.set({ ...ended, undo_floor: undos, redo_floor: redos })
    this.queued.length = 0
    this.writing = null
    this.confirmed = null
    this.active = null
    clearTimeout(this.marker_timer)
    this.notice(message)
    this.trace('ended')
  }

  dispose(): void {
    this.disposed = true
    this.queued.length = 0
    clearTimeout(this.marker_timer)
  }

  // The board takes the revision back; this page then sees it arrive like any other change.
  private async agent(direction: Direction): Promise<void> {
    const steps = direction === 'undo' ? this.timeline.get().undos : this.timeline.get().redos
    const top = steps[steps.length - 1]
    assert(top !== undefined, 'an agent step is on top')
    const active = { at: this.counts(), seen: this.timeline.get().seen, edited: false }
    this.active = active
    this.timeline.set(timeline_reverting(this.timeline.get(), top.sequence))
    assert(!this.requesting, 'only one board request at a time, even after a foreign marker')
    this.requesting = true
    const answer = await this.revert(top.sequence, active.seen)
    this.requesting = false

    if (this.disposed) return

    if (this.active !== active) {
      this.drain()
      return
    }

    const timeline = this.timeline.get()

    // Only this request's own marker passes while it stays active. With it, the revision was
    // taken back as asked, by this tap or by the same tap on another page, whatever the answer.
    const taken = timeline.seen !== active.seen

    if (answer.kind === 'reverted' || taken) {
      const sequence = answer.kind === 'reverted' ? answer.sequence : timeline.seen
      this.confirmed = { direction, sequence }
      this.marker_timer = setTimeout(() => {
        this.end('The board did not sync the change. Check the connection before continuing.')
      }, marker_wait_ms)
      this.settle()
      return
    }

    this.queued.length = 0
    this.notice(answer.message)
    this.active = null
    const result =
      answer.kind === 'refused'
        ? timeline_refused(timeline, direction, active.at)
        : timeline_failed(timeline)
    this.timeline.set(active.edited ? timeline_edited(result) : result)
    this.trace(answer.kind)
  }

  // HTTP confirms persistence; the room marker confirms that local records are safe to undo.
  // Either may arrive first. Never drain gestures inside a remote store transaction.
  private settle(): void {
    const confirmed = this.confirmed
    const timeline = this.timeline.get()

    if (!confirmed || timeline.seen < confirmed.sequence) return

    clearTimeout(this.marker_timer)
    this.confirmed = null
    const active = this.active
    assert(active !== null, 'both confirmations name an active request')
    this.active = null
    assert(timeline.seen === confirmed.sequence, 'both confirmations name the same revision')
    const result = timeline_reverted(timeline, confirmed.direction, confirmed.sequence, active.at)
    this.timeline.set(active.edited ? timeline_edited(result) : result)
    this.trace('settled')
    this.expire('undo')
    this.expire('redo')
    this.drain()
  }

  private drain(): void {
    if (this.queued.length === 0) return

    queueMicrotask(() => {
      while (!this.disposed && !this.requesting && !this.active && this.queued.length) {
        const direction = this.queued.shift()!

        if (this.next(direction) === 'none') {
          this.notice(`Nothing left to ${direction}.`)
          continue
        }

        this.step(direction)
      }
    })
  }

  // Runs inside every store change, before anyone else sees it, in the order changes happen.
  intercept(changes: Changes, source: 'user' | 'remote'): void {
    if (source === 'remote') {
      const change = changes.updated[TLDOCUMENT_ID]
      const document = change?.[1] ?? changes.added[TLDOCUMENT_ID]
      const marker = native_marker_read(document?.meta)

      if (marker !== null) this.marker(marker, document?.meta)

      return
    }

    if (!this.applying && scene_changed(changes)) {
      if (this.writing) this.ink_continued(this.writing, changes)

      if (this.queued.length) {
        this.queued.length = 0
        this.notice('New drawing started. Pending Undo or Redo taps were canceled.')
      }

      if (this.active) this.active.edited = true
      else this.timeline.set(timeline_edited(this.timeline.get()))
    }
  }

  // Only move revisions below the stroke if the next sample continues the *same* create
  // from the same bytes. A remote modification of that stroke stays protected by board CAS.
  private ink_continued(writing: NonNullable<typeof this.writing>, changes: Changes): void {
    this.writing = null
    const previous = changes.updated[writing.record.id]?.[0]

    if (
      this.history.pendingDiff.debug().diff !== writing.diff ||
      !isEqual(previous, writing.record)
    ) {
      return
    }

    const timeline = this.timeline.get()
    const steps = timeline.undos
    const start = steps.findIndex((step) => step.sequence >= writing.sequence)

    if (start < 0 || (steps[start - 1]?.at ?? timeline.undo_floor) > writing.at) return

    const undos = steps.map((step, i) => (i < start ? step : { ...step, at: writing.at }))
    this.timeline.set({ ...timeline, undos })
  }

  private marker(marker: NativeMarker, meta: unknown): void {
    const before = this.timeline.get()

    if (marker.sequence <= before.seen) return

    const next = marker.sequence === before.seen + 1
    const own = next && before.reverting !== null && marker.reverts === before.reverting

    if (!own && (this.active || this.queued.length)) {
      const message = 'Another revision arrived. Check the drawing before continuing.'

      // Only a request against the observed head could have committed. If its marker arrived
      // but its answer did not, keep the new revision above a barrier rather than guessing.
      if (this.confirmed || (this.active && this.active.seen !== before.seen)) this.end(message)
      else {
        if (this.active) this.timeline.set(timeline_failed(before))

        this.active = null
        this.queued.length = 0
        this.notice(message)
      }
    }

    // Only revisions missed before this one need the trail; it is not read on the usual path.
    const trail = next ? null : native_trail_read(meta, marker)
    const arrival = timeline_arrived(this.timeline.get(), marker, trail, this.counts())
    this.timeline.set(arrival.timeline)

    // Said now, while it happens: a disabled Undo with strokes left explains nothing.
    if (arrival.interruption !== null) this.notice(interruption_notices[arrival.interruption])

    const ink = marker.reverts === null && next ? open_ink(this.history) : null

    if (!ink) this.writing = null
    else if (this.writing?.diff !== ink.diff) this.writing = { ...ink, sequence: marker.sequence }

    this.settle()
    this.trace(arrival_event(marker, arrival, { own, next }))
    this.expire('undo')
    this.expire('redo')
  }
}

function seen_read(meta: unknown): number {
  const marker = native_marker_read(meta)
  return marker === null ? 0 : marker.sequence
}
