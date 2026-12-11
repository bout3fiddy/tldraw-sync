// What the iPad's shared history is doing at this moment, as one value: the timeline, the one
// request it may have with the board, the taps waiting behind it, and an open stroke a revision
// arrived under. Every transition is a pure function from that value and what happened to the
// next value and a list of effects; `native_history.ts` holds the value and performs them.
//
// A request is in exactly one phase, so the combinations that used to be several fields
// agreeing with each other cannot be written down wrongly:
//
//   idle        nothing is asked of the board.
//   asking      the board has been asked to take a revision back and has not answered. `taken`
//               says its marker already arrived through the room, before the answer.
//   confirming  the board answered that it took the revision back; its marker has not arrived.
//   abandoned   a revision by someone else arrived while asking. The answer is still awaited,
//               so that only one request is ever in flight, and is ignored when it comes.
//
// A request is in flight exactly while asking or abandoned, and the marker timer runs exactly
// while confirming: both effects are issued by the phase change itself, nowhere else.

import { assert } from '../shared/assert'
import type { NativeMarker, NativeTrail } from '../shared/native_scene'
import {
  redo_next,
  step_expired,
  timeline_arrived,
  timeline_create,
  timeline_edited,
  timeline_ended,
  timeline_reverted,
  undo_next,
  type Arrival,
  type Counts,
  type Interruption,
  type NativeTimeline,
  type Next,
} from './native_timeline'

export type Direction = 'undo' | 'redo'

export const queued_taps_max = 8

// One request to the board: the revision asked to be taken back, the history counts and the
// newest revision seen when it was asked, and whether the person has drawn since.
export type Flight = {
  readonly direction: Direction
  readonly target: number
  readonly at: Counts
  readonly seen: number
  readonly edited: boolean
}

export type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'asking'; readonly flight: Flight; readonly taken: boolean }
  | { readonly kind: 'confirming'; readonly flight: Flight; readonly sequence: number }
  | { readonly kind: 'abandoned' }

// An unfinished stroke that a revision arrived under: where it lies in tldraw's history, and
// which revision. `record` and `diff` are compared by the holder, never read here.
export type Ink = {
  readonly record: unknown
  readonly diff: unknown
  readonly at: number
  readonly sequence: number
}

export type Flow = {
  readonly timeline: NativeTimeline
  readonly phase: Phase
  readonly queued: readonly Direction[]
  readonly ink: Ink | null
}

// What a transition may read of tldraw's own history. It is asked, never changed.
export type Local = {
  counts(): Counts
  depth(direction: Direction, floor: number): number | null
  open_ink(): Omit<Ink, 'sequence'> | null
}

export type RevertAnswer =
  | { readonly kind: 'reverted'; readonly sequence: number }
  | { readonly kind: 'refused'; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string }

// What an opt-in diagnostic on this device may be told (`undo_log.ts`): the name of what
// happened and counts, never a record, an id or a position.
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

export type Effect =
  | { readonly kind: 'notice'; readonly text: string }
  | { readonly kind: 'request'; readonly sequence: number; readonly seen: number }
  | { readonly kind: 'timer'; readonly on: boolean }
  | { readonly kind: 'drain' }
  | { readonly kind: 'trace'; readonly event: HistoryEvent; readonly flow: Flow }

export type Result = { readonly flow: Flow; readonly effects: readonly Effect[] }

const expired_notices: Record<Direction, string> = {
  undo: 'That change is too old for the board to take back. Undo ends here.',
  redo: 'That change is too old for the board to bring back. Redo ends here.',
}

const interruption_notices: Record<Interruption, string> = {
  missed: 'Too much changed while this device was away. Undo starts again from here.',
  out_of_order: 'An earlier change was taken back elsewhere. Undo starts again from here.',
}

const foreign_notice = 'Another revision arrived. Check the drawing before continuing.'
const unsynced_notice = 'The board did not sync the change. Check the connection before continuing.'

export function flow_create(seen: number): Flow {
  const flow: Flow = {
    timeline: timeline_create(seen),
    phase: { kind: 'idle' },
    queued: [],
    ink: null,
  }
  assert(flow_reverting(flow) === null, 'a new history asks nothing of the board')
  return flow
}

// The revision the board is being asked to take back, or has said it took back.
export function flow_reverting(flow: Flow): number | null {
  const phase = flow.phase
  return phase.kind === 'asking' || phase.kind === 'confirming' ? phase.flight.target : null
}

export function flow_boundary(timeline: NativeTimeline, direction: Direction): number {
  return direction === 'undo'
    ? (timeline.undos.at(-1)?.at ?? timeline.undo_floor)
    : (timeline.redos.at(-1)?.at ?? timeline.redo_floor)
}

export function flow_next(flow: Flow, direction: Direction, local: Local): Next | 'limit' {
  const depth = local.depth(direction, flow_boundary(flow.timeline, direction))

  if (depth === null) return 'limit'

  // While the board decides one step, the order of the next is not yet known.
  if (flow_reverting(flow) !== null) return 'none'

  return direction === 'undo' ? undo_next(flow.timeline, depth) : redo_next(flow.timeline, depth)
}

// The button stays live while a revert is under way, so a tap made then can wait its turn.
export function flow_available(flow: Flow, direction: Direction, local: Local): boolean {
  if (flow_reverting(flow) !== null) return true

  return flow_next(flow, direction, local) !== 'none'
}

// One transition being worked out: the value so far and the effects so far.
class Run {
  readonly effects: Effect[] = []

  constructor(
    public flow: Flow,
    readonly local: Local,
  ) {}

  result(): Result {
    assert(this.flow.queued.length <= queued_taps_max, 'waiting taps are bounded')
    return { flow: this.flow, effects: this.effects }
  }

  set(patch: Partial<Flow>): void {
    assert(patch.phase === undefined, 'a phase changes only through phase_set')
    this.flow = { ...this.flow, ...patch }
  }

  notice(text: string): void {
    this.effects.push({ kind: 'notice', text })
  }

  trace(event: HistoryEvent): void {
    this.effects.push({ kind: 'trace', event, flow: this.flow })
  }

  // The only place a request is sent or the marker timer is set: with the phase that owns it.
  phase_set(phase: Phase): void {
    const before = this.flow.phase

    if (before.kind === 'confirming' && phase.kind !== 'confirming') {
      this.effects.push({ kind: 'timer', on: false })
    }

    if (phase.kind === 'asking' && before.kind !== 'asking') {
      assert(before.kind === 'idle', 'only one request to the board at a time')
      const { target, seen } = phase.flight
      this.effects.push({ kind: 'request', sequence: target, seen })
    }

    if (phase.kind === 'confirming') {
      assert(before.kind === 'asking', 'only an answered request waits for its marker')
      this.effects.push({ kind: 'timer', on: true })
    }

    this.flow = { ...this.flow, phase }
  }

  // History below this point cannot be ordered: it ends here, both ways, and says so. A
  // request still unanswered stays awaited, and its answer will be ignored.
  end(message: string): void {
    const { undos, redos } = this.local.counts()
    const ended = timeline_create(this.flow.timeline.seen)
    const kind = this.flow.phase.kind

    if (kind === 'asking') this.phase_set({ kind: 'abandoned' })

    if (kind === 'confirming') this.phase_set({ kind: 'idle' })

    this.set({
      timeline: { ...ended, undo_floor: undos, redo_floor: redos },
      queued: [],
      ink: null,
    })
    this.notice(message)
    this.trace('ended')
  }

  // When the next step is one the board has let go, that direction ends here. It is said as
  // the step comes up, by the arrival or the tap that uncovered it, not by a refusal later.
  expire(direction: Direction): void {
    const { timeline } = this.flow

    if (flow_reverting(this.flow) !== null || !step_expired(timeline, direction)) return

    if (flow_next(this.flow, direction, this.local) !== 'agent') return

    this.set({ timeline: timeline_ended(timeline, direction, this.local.counts()) })
    this.notice(expired_notices[direction])
    this.trace('ended')
  }

  // The board took the step back and this page has seen it arrive: both are needed before a
  // waiting tap may run, since HTTP confirms it is saved and the room that records are current.
  settle(flight: Flight, sequence: number): void {
    const { timeline } = this.flow
    assert(timeline.seen === sequence, 'both confirmations name the same revision')

    const { direction, target, at } = flight
    const reverted = timeline_reverted(timeline, direction, target, sequence, at)
    this.phase_set({ kind: 'idle' })
    this.set({ timeline: flight.edited ? timeline_edited(reverted) : reverted })
    this.trace('settled')
    this.expire('undo')
    this.expire('redo')

    if (this.flow.queued.length > 0) this.effects.push({ kind: 'drain' })
  }

  // A revision that is not this page's own request arrived while taps or a request waited.
  foreign(): void {
    const phase = this.flow.phase
    const flying = phase.kind === 'asking' || phase.kind === 'confirming'

    if (!flying && this.flow.queued.length === 0) return

    // Only a request against the observed head could have committed. If its marker arrived
    // but its answer did not, keep the new revision above a barrier rather than guessing.
    if (phase.kind === 'confirming' || (phase.kind === 'asking' && phase.taken)) {
      this.end(foreign_notice)
      return
    }

    if (phase.kind === 'asking') this.phase_set({ kind: 'abandoned' })

    this.set({ queued: [] })
    this.notice(foreign_notice)
  }
}

// A tap on Undo or Redo. Admitted: the holder runs the step now. Otherwise it waits its turn
// behind the board, or is turned away when too many already wait.
export function flow_tap(
  flow: Flow,
  direction: Direction,
  local: Local,
): { readonly admitted: boolean; readonly result: Result } {
  const run = new Run(flow, local)

  if (flow.phase.kind === 'idle' && flow.queued.length === 0) {
    return { admitted: true, result: run.result() }
  }

  if (flow.queued.length < queued_taps_max) {
    run.set({ queued: [...flow.queued, direction] })
    run.trace('queued')
  } else {
    run.notice('Too many pending taps. Wait for the board and try again.')
    run.trace('overloaded')
  }

  return { admitted: false, result: run.result() }
}

export function flow_expire(flow: Flow, direction: Direction, local: Local): Result {
  const run = new Run(flow, local)
  run.expire(direction)
  return run.result()
}

// The step on top is the agent's: ask the board to take it back.
export function flow_ask(flow: Flow, direction: Direction, local: Local): Result {
  assert(flow.phase.kind === 'idle', 'a step is taken only when nothing is asked')

  const steps = direction === 'undo' ? flow.timeline.undos : flow.timeline.redos
  const top = steps[steps.length - 1]
  assert(top !== undefined, 'an agent step is on top')
  const run = new Run(flow, local)
  const at = local.counts()
  const { seen } = flow.timeline
  const flight: Flight = { direction, target: top.sequence, at, seen, edited: false }
  run.phase_set({ kind: 'asking', flight, taken: false })
  return run.result()
}

export function flow_end(flow: Flow, message: string, local: Local): Result {
  const run = new Run(flow, local)
  run.end(message)
  return run.result()
}

// The board answered the one request in flight.
export function flow_answered(flow: Flow, answer: RevertAnswer, local: Local): Result {
  const run = new Run(flow, local)
  const phase = flow.phase
  assert(phase.kind === 'asking' || phase.kind === 'abandoned', 'an answer follows a request')

  if (phase.kind === 'abandoned') {
    run.phase_set({ kind: 'idle' })

    if (flow.queued.length > 0) run.effects.push({ kind: 'drain' })

    return run.result()
  }

  const { flight } = phase

  // With its own marker seen, the revision was taken back as asked, by this tap or by the same
  // tap on another page, whatever the answer says.
  if (answer.kind === 'reverted' || phase.taken) {
    const sequence = answer.kind === 'reverted' ? answer.sequence : flow.timeline.seen

    if (phase.taken) run.settle(flight, sequence)
    else run.phase_set({ kind: 'confirming', flight, sequence })

    return run.result()
  }

  run.phase_set({ kind: 'idle' })
  const { timeline } = flow
  const kept =
    answer.kind === 'refused' ? timeline_ended(timeline, flight.direction, flight.at) : timeline
  run.set({ queued: [], timeline: flight.edited ? timeline_edited(kept) : kept })
  run.notice(answer.message)
  run.trace(answer.kind)
  return run.result()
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

// A marker arrived from the board through the room. `trail` is read only when revisions
// before this one were missed.
export function flow_marker(
  flow: Flow,
  marker: NativeMarker,
  trail: () => NativeTrail | null,
  local: Local,
): Result {
  if (marker.sequence <= flow.timeline.seen) return { flow, effects: [] }

  const run = new Run(flow, local)
  const next = marker.sequence === flow.timeline.seen + 1
  const target = flow_reverting(flow)
  const own = next && target !== null && marker.reverts === target

  if (!own) run.foreign()

  const reverting = flow_reverting(run.flow)
  assert(own === (reverting !== null), 'only this page’s own marker passes a request')
  const missed = next ? null : trail()
  const arrival = timeline_arrived(run.flow.timeline, marker, missed, local.counts(), reverting)
  run.set({ timeline: arrival.timeline })

  if (own && run.flow.phase.kind === 'asking') run.flow = taken(run.flow)

  // Said now, while it happens: a disabled Undo with strokes left explains nothing.
  if (arrival.interruption !== null) run.notice(interruption_notices[arrival.interruption])

  run.set({ ink: ink_arrived(run.flow.ink, marker, next, local) })
  const phase = run.flow.phase

  if (phase.kind === 'confirming') run.settle(phase.flight, phase.sequence)

  run.trace(arrival_event(marker, arrival, { own, next }))
  run.expire('undo')
  run.expire('redo')
  return run.result()
}

function taken(flow: Flow): Flow {
  assert(flow.phase.kind === 'asking', 'only an unanswered request can be overtaken')
  assert(flow.timeline.seen === flow.phase.flight.seen + 1, 'its marker is the next revision')
  return { ...flow, phase: { ...flow.phase, taken: true } }
}

// A marker can arrive between pen-down and pen-up. Only a new revision that is the very next
// one is placed under a stroke still open; anything else forgets the stroke.
function ink_arrived(ink: Ink | null, marker: NativeMarker, next: boolean, local: Local) {
  const open = marker.reverts === null && next ? local.open_ink() : null

  if (open === null) return null

  if (ink !== null && ink.diff === open.diff) return ink

  return { ...open, sequence: marker.sequence }
}

// The person changed the scene. `ink_continues`: the change extends, from the same bytes, the
// open stroke a revision arrived under, so that revision moves below the stroke as one step.
export function flow_edited(flow: Flow, ink_continues: boolean, local: Local): Result {
  const run = new Run(flow, local)
  const ink = flow.ink
  run.set({ ink: null })

  if (ink !== null && ink_continues) run.set({ timeline: ink_rebased(flow.timeline, ink) })

  if (flow.queued.length > 0) {
    run.set({ queued: [] })
    run.notice('New drawing started. Pending Undo or Redo taps were canceled.')
  }

  const phase = run.flow.phase

  if (phase.kind === 'asking' || phase.kind === 'confirming') {
    run.flow = { ...run.flow, phase: { ...phase, flight: { ...phase.flight, edited: true } } }
  } else {
    // What was undone can no longer be redone, as in tldraw itself.
    run.set({ timeline: timeline_edited(run.flow.timeline) })
  }

  return run.result()
}

function ink_rebased(timeline: NativeTimeline, ink: Ink): NativeTimeline {
  const steps = timeline.undos
  const start = steps.findIndex((step) => step.sequence >= ink.sequence)

  if (start < 0 || (steps[start - 1]?.at ?? timeline.undo_floor) > ink.at) return timeline

  const undos = steps.map((step, index) => (index < start ? step : { ...step, at: ink.at }))
  assert(undos.length === steps.length, 'rebasing moves steps, it does not drop them')
  return { ...timeline, undos }
}

// The marker of an answered revert never came through the room. A timer that fires after its
// request is over changes nothing.
export function flow_timed_out(flow: Flow, local: Local): Result {
  if (flow.phase.kind !== 'confirming') return { flow, effects: [] }

  return flow_end(flow, unsynced_notice, local)
}

// The next waiting tap, once nothing is asked of the board. `step`: the holder runs it now.
export function flow_dequeue(
  flow: Flow,
  local: Local,
): { readonly direction: Direction; readonly step: boolean; readonly result: Result } | null {
  const direction = flow.queued[0]

  if (flow.phase.kind !== 'idle' || direction === undefined) return null

  const run = new Run(flow, local)
  run.set({ queued: flow.queued.slice(1) })
  const step = flow_next(run.flow, direction, local) !== 'none'

  if (!step) run.notice(`Nothing left to ${direction}.`)

  return { direction, step, result: run.result() }
}
