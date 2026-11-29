// One Undo and one Redo on the iPad for the person's edits and the agent's revisions together,
// newest first. The person's edits stay in tldraw's own history. An agent revision arrives
// from the board, already saved, with a marker in the document's meta (`native_scene.ts`); it
// is placed against the editor's scene history, not its selection or other local UI. An open
// stroke that continues unchanged past the revision is one later step. Check local diffs
// against the records here; the board checks a revision revert against its journal and room.
// A queued tap waits for both persistence and the matching room marker.
//
// Where the order cannot be known, Undo and Redo stop rather than guess: a revision the board
// refuses to take back, one missed while offline, or one taken back elsewhere ends the history
// below it. A step of the person's that the agent's revision came after is then not undone.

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
import { native_marker_read, native_route_revert, type NativeMarker } from '../shared/native_scene'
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

// A marker that arrived from the board. Only the next revision in order is placed: anything
// else was missed, or taken back somewhere other than here, and ends history at this point.
export function timeline_marker(
  timeline: NativeTimeline,
  marker: NativeMarker,
  counts: Counts,
): NativeTimeline {
  if (marker.sequence <= timeline.seen) return timeline

  const next = marker.sequence === timeline.seen + 1
  const own = marker.reverts !== null && marker.reverts === timeline.reverting

  if (next && own) return { ...timeline, seen: marker.sequence }

  if (!next || marker.reverts !== null) return barrier(timeline, counts, marker.sequence)

  // A new agent revision, like a new edit, ends what could be redone before it.
  const step = { sequence: marker.sequence, at: counts.undos }
  const kept = timeline.undos.slice(Math.max(0, timeline.undos.length + 1 - native_steps_max))
  const dropped = timeline.undos[timeline.undos.length - kept.length - 1]
  const undo_floor = dropped === undefined ? timeline.undo_floor : dropped.at
  const placed = { ...timeline, undos: [...kept, step], undo_floor, seen: marker.sequence }
  assert(placed.undos.length <= native_steps_max, 'steps are bounded')
  return { ...placed, redos: [], redo_floor: counts.redos }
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

  const base = { ...timeline, reverting: null }

  if (direction === 'undo') return { ...base, undos: [], undo_floor: counts.undos }

  return { ...base, redos: [], redo_floor: counts.redos }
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

    if (response.status === 409 || response.status === 404) {
      return { kind: 'refused', message: 'The agent’s change has changed since. It stays.' }
    }

    return { kind: 'failed', message: 'The Mac could not undo that just now. Try again.' }
  }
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
): () => void {
  const original: Methods = {
    undo: editor.undo,
    redo: editor.redo,
    getCanUndo: editor.getCanUndo,
    getCanRedo: editor.getCanRedo,
  }
  const history = new NativeHistory(editor, revert, notice)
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
    if (!this.requesting && !this.active && !this.queued.length) this.step(direction)
    else if (this.queued.length < queued_taps_max) this.queued.push(direction)
    else this.notice('Too many pending taps. Wait for the board and try again.')

    return this.editor
  }

  private step(direction: Direction): void {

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

    if (answer.kind === 'reverted') {
      this.confirmed = { direction, sequence: answer.sequence }
      this.marker_timer = setTimeout(() => {
        this.end('The board did not sync the change. Check the connection before continuing.')
      }, marker_wait_ms)
      this.settle()
      return
    }

    this.queued.length = 0
    this.notice(answer.message)
    this.active = null
    const ended = answer.kind === 'refused' || timeline.seen !== active.seen
    const result = ended
      ? timeline_refused(timeline, direction, active.at)
      : timeline_failed(timeline)
    this.timeline.set(active.edited ? timeline_edited(result) : result)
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

      if (marker !== null) this.marker(marker)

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

  private marker(marker: NativeMarker): void {
    const before = this.timeline.get()

    if (marker.sequence <= before.seen) return

    const own =
      before.reverting !== null &&
      marker.reverts === before.reverting &&
      marker.sequence === before.seen + 1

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

    this.timeline.set(timeline_marker(this.timeline.get(), marker, this.counts()))
    const ink =
      marker.reverts === null && marker.sequence === before.seen + 1 ? open_ink(this.history) : null

    if (!ink) this.writing = null
    else if (this.writing?.diff !== ink.diff) this.writing = { ...ink, sequence: marker.sequence }

    this.settle()
  }
}

function seen_read(meta: unknown): number {
  const marker = native_marker_read(meta)
  return marker === null ? 0 : marker.sequence
}
