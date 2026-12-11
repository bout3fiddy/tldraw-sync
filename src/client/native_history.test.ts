// The iPad's one history on a real tldraw store and the editor's own `HistoryManager`: the
// person's steps through tldraw, the agent's revisions arriving as remote changes with their
// marker, and the board answering a revert the way `native_scene.ts` does. The journey is the
// one a person makes: a rough box, the agent tidies it, an arrow, Undo, Undo, Redo, Redo.

import { segment_points, segments_free } from '../shared/ink_points'
import { expect, test } from 'bun:test'
import {
  createTLSchema,
  createTLStore,
  HistoryManager,
  isEqual,
  TLDOCUMENT_ID,
  type Editor,
  type TLRecord,
  type TLStore,
} from 'tldraw'
import { assert } from '../shared/assert'
import {
  native_marker_key,
  native_trail_key,
  native_trail_max,
  native_trail_write,
  type NativeMarker,
  type NativeTrail,
} from '../shared/native_scene'
import {
  native_history_install,
  redo_next,
  timeline_arrived,
  timeline_create,
  undo_next,
  type Revert,
  type RevertAnswer,
} from './native_history'

type Point = { x: number; y: number; z: number }

// As the canvas keeps them: pressure is stored in steps, not to the last digit.
const rough_points: Point[] = segment_points(
  segments_free([
    { x: 0, y: 0, z: 0.31 },
    { x: 98, y: 3, z: 0.47 },
    { x: 101, y: 77, z: 0.52 },
  ])[0]!,
)
const tidy_points: Point[] = [
  { x: 0, y: 0, z: 0.5 },
  { x: 100, y: 0, z: 0.5 },
  { x: 100, y: 80, z: 0.5 },
]

const missed_notice = 'Too much changed while this device was away. Undo starts again from here.'
const order_notice = 'An earlier change was taken back elsewhere. Undo starts again from here.'
const expired_notice = 'That change is too old for the board to take back. Undo ends here.'

class Pad {
  readonly store: TLStore
  readonly history: HistoryManager<TLRecord>
  readonly editor: Editor
  readonly notices: string[] = []
  readonly asked: number[] = []
  answers: RevertAnswer[] = []
  readonly uninstall: () => void

  // A board that answers by itself, in place of the listed answers.
  board: Revert | null = null

  constructor() {
    this.store = createTLStore({ schema: createTLSchema() })
    ;(this.store as unknown as { ensureStoreIsUsable(): void }).ensureStoreIsUsable()
    this.history = new HistoryManager<TLRecord>({ store: this.store })
    const history = this.history
    const fake = {
      store: this.store,
      complete: () => fake,
      history,
      undo: () => (history.undo(), fake),
      redo: () => (history.redo(), fake),
      getCanUndo: () => history.getNumUndos() > 0,
      getCanRedo: () => history.getNumRedos() > 0,
    }
    this.editor = fake as unknown as Editor
    const revert: Revert = async (sequence, seen) => {
      this.asked.push(sequence)

      if (this.board !== null) return this.board(sequence, seen)

      const answer = this.answers.shift()
      assert(answer !== undefined, 'the test says how the board answers')
      return answer
    }
    this.uninstall = native_history_install(this.editor, revert, (text) => this.notices.push(text))
  }

  page(): string {
    const page = this.store.allRecords().find((record) => record.typeName === 'page')
    assert(page !== undefined, 'a usable store has a page')
    return page.id
  }

  // A gesture: one stopping point, then local writes, as the editor's tools make them.
  person(name: string, change: () => void): void {
    ;(this.history as unknown as { _mark(id: string): void })._mark(name)
    change()
  }

  // What the board's push looks like here: records and the marker in one remote change, with
  // the trail of retained revisions when the board wrote one.
  remote(
    records: TLRecord[],
    marker: NativeMarker,
    trail: NativeTrail | null = null,
    removed: string[] = [],
  ): void {
    const document = this.store.get(TLDOCUMENT_ID)
    assert(document !== undefined, 'the store has its document')
    const hint = trail === null ? {} : { [native_trail_key]: trail.map((step) => ({ ...step })) }
    const meta = { ...document.meta, [native_marker_key]: marker, ...hint }
    this.store.mergeRemoteChanges(() => {
      this.store.remove(removed as TLRecord['id'][])
      this.store.put([...records, { ...document, meta }])
    })
  }

  shapes(): TLRecord[] {
    return this.store.allRecords().filter((record) => record.typeName === 'shape')
  }

  ids(): string[] {
    return this.shapes()
      .map((shape) => String(shape.id))
      .sort()
  }

  points(id: string): Point[] | null {
    const shape = this.store.get(id as TLRecord['id']) as { props: { segments: any[] } } | undefined
    return shape === undefined ? null : segment_points(shape.props.segments[0])
  }

  // Undo or Redo pressed, and the board's answer awaited.
  async press(direction: 'undo' | 'redo'): Promise<void> {
    if (direction === 'undo') this.editor.undo()
    else this.editor.redo()

    await Promise.resolve()
    await Promise.resolve()
  }
}

function stroke(pad: Pad, id: string, points: Point[], x = 100): TLRecord {
  return {
    id,
    typeName: 'shape',
    type: 'draw',
    x,
    y: 100,
    rotation: 0,
    index: 'a1',
    parentId: pad.page(),
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      color: 'black',
      fill: 'none',
      dash: 'draw',
      size: 'm',
      segments: segments_free(points),
      isComplete: true,
      isClosed: false,
      isPen: true,
      scale: 1,
      scaleX: 1,
      scaleY: 1,
    },
  } as unknown as TLRecord
}

test('one Undo and Redo walk the person and the agent back and forth in time', async () => {
  const pad = new Pad()
  const rough = stroke(pad, 'shape:rough', rough_points)
  const tidied = stroke(pad, 'shape:rough', tidy_points)
  const arrow = stroke(pad, 'shape:arrow', rough_points, 400)
  pad.person('box', () => pad.store.put([rough]))
  pad.remote([tidied], { sequence: 1, reverts: null })
  pad.person('arrow', () => pad.store.put([arrow]))

  // Undo: the arrow, which tldraw takes back.
  await pad.press('undo')
  expect(pad.points('shape:arrow')).toBe(null)
  expect(pad.asked).toEqual([])

  // Undo: the agent's tidy, which the board takes back; this page sees it arrive.
  pad.answers = [{ kind: 'reverted', sequence: 2 }]
  await pad.press('undo')
  expect(pad.asked).toEqual([1])
  pad.remote([rough], { sequence: 2, reverts: 1 })
  expect(pad.points('shape:rough')).toEqual(rough_points)

  // Undo: the box itself. Then Redo brings the three back in order.
  await pad.press('undo')
  expect(pad.points('shape:rough')).toBe(null)
  await pad.press('redo')
  expect(pad.points('shape:rough')).toEqual(rough_points)
  pad.answers = [{ kind: 'reverted', sequence: 3 }]
  await pad.press('redo')
  expect(pad.asked).toEqual([1, 2])
  pad.remote([tidied], { sequence: 3, reverts: 2 })
  await pad.press('redo')
  expect(pad.points('shape:arrow')).toEqual(rough_points)
  expect(pad.points('shape:rough')).toEqual(tidy_points)
  expect(pad.editor.getCanRedo()).toBe(false)

  // And back again: the arrow, then the redone tidy, which is reverted as revision 3.
  await pad.press('undo')
  pad.answers = [{ kind: 'reverted', sequence: 4 }]
  await pad.press('undo')
  expect(pad.asked).toEqual([1, 2, 3])
  pad.uninstall()
})

test('a revision the board will not take back ends Undo there; a lost one just waits', async () => {
  const pad = new Pad()
  pad.person('box', () => pad.store.put([stroke(pad, 'shape:rough', rough_points)]))
  pad.remote([stroke(pad, 'shape:rough', tidy_points)], { sequence: 1, reverts: null })

  // The Mac did not answer: nothing changes, and Undo still means the agent's revision.
  pad.answers = [{ kind: 'failed', message: 'The computer did not answer. Try again.' }]
  await pad.press('undo')
  expect(pad.notices).toEqual(['The computer did not answer. Try again.'])
  expect(pad.editor.getCanUndo()).toBe(true)

  // Refused: the person's box under it is not undone, since that would drop the agent's work.
  pad.answers = [{ kind: 'refused', message: 'It stays.' }]
  await pad.press('undo')
  expect(pad.asked).toEqual([1, 1])
  expect(pad.editor.getCanUndo()).toBe(false)
  await pad.press('undo')
  expect(pad.points('shape:rough')).toEqual(tidy_points)
  pad.uninstall()
})

test('a new edit ends Redo; a revision missed with no trail ends Undo and says so', async () => {
  const pad = new Pad()
  pad.person('box', () => pad.store.put([stroke(pad, 'shape:rough', rough_points)]))
  pad.remote([stroke(pad, 'shape:rough', tidy_points)], { sequence: 1, reverts: null })
  pad.answers = [{ kind: 'reverted', sequence: 2 }]
  await pad.press('undo')
  pad.remote([stroke(pad, 'shape:rough', rough_points)], { sequence: 2, reverts: 1 })
  expect(pad.editor.getCanRedo()).toBe(true)
  pad.person('note', () => pad.store.put([stroke(pad, 'shape:note', rough_points, 700)]))
  expect(pad.editor.getCanRedo()).toBe(false)

  // Revision 4 arrives, but 3 was never seen and nothing says what it was: the order below
  // is unknown. The person is told as it happens, without a tap spent finding out.
  pad.remote([stroke(pad, 'shape:other', tidy_points, 900)], { sequence: 4, reverts: null })
  expect(pad.editor.getCanUndo()).toBe(false)
  expect(pad.notices).toEqual([missed_notice])
  expect(pad.asked).toEqual([1])
  pad.uninstall()
})

test('queued Undo waits for the room as well as the HTTP answer', async () => {
  const pad = new Pad()
  const rough = stroke(pad, 'shape:rough', rough_points)
  pad.person('box', () => pad.store.put([rough]))
  pad.remote([stroke(pad, rough.id, tidy_points)], { sequence: 1, reverts: null })
  pad.answers = [{ kind: 'reverted', sequence: 2 }]
  await pad.press('undo')
  await pad.press('undo')
  expect(pad.points(rough.id)).toEqual(tidy_points)
  pad.remote([rough], { sequence: 2, reverts: 1 })
  await Promise.resolve()
  expect(pad.points(rough.id)).toBeNull()
  await pad.press('redo')
  expect(pad.points(rough.id)).toEqual(rough_points)
  pad.uninstall()
})

test('a stroke drawn during a revert remains undoable, without an older Redo', async () => {
  const pad = new Pad()
  const rough = stroke(pad, 'shape:rough', rough_points)
  pad.person('box', () => pad.store.put([rough]))
  pad.remote([stroke(pad, rough.id, tidy_points)], { sequence: 1, reverts: null })
  pad.answers = [{ kind: 'reverted', sequence: 2 }]
  await pad.press('undo')
  pad.person('arrow', () => pad.store.put([stroke(pad, 'shape:arrow', tidy_points)]))
  await pad.press('undo')
  pad.remote([rough], { sequence: 2, reverts: 1 })
  await Promise.resolve()
  expect(pad.points('shape:arrow')).toBeNull()
  expect(pad.points(rough.id)).toEqual(rough_points)
  await pad.press('redo')
  expect(pad.points('shape:arrow')).toEqual(tidy_points)
  expect(pad.editor.getCanRedo()).toBe(false)
  expect(pad.asked).toEqual([1])
  pad.uninstall()
})

test('the eight queued taps run in order; the ninth gets an overload notice', async () => {
  const pad = new Pad()
  const rough = stroke(pad, 'shape:rough', rough_points)
  pad.person('box', () => pad.store.put([rough]))
  pad.remote([stroke(pad, rough.id, tidy_points)], { sequence: 1, reverts: null })
  pad.answers = [{ kind: 'reverted', sequence: 2 }]
  pad.editor.undo()
  pad.remote([rough], { sequence: 2, reverts: 1 })
  const events: string[] = []
  const effects = pad.store.sideEffects
  const off_create = effects.registerAfterCreateHandler('shape', () => {
    events.push('redo')
  })
  const off_remove = effects.registerAfterDeleteHandler('shape', () => {
    events.push('undo')
  })

  for (let i = 0; i < 4; i++) {
    pad.editor.undo()
    pad.editor.redo()
  }

  pad.editor.undo()
  await Promise.resolve()
  await Promise.resolve()
  expect(pad.asked).toEqual([1])
  expect(pad.points(rough.id)).toEqual(rough_points)
  expect(events).toEqual(['undo', 'redo', 'undo', 'redo', 'undo', 'redo', 'undo', 'redo'])
  expect(pad.notices).toEqual(['Too many pending taps. Wait for the board and try again.'])
  off_create()
  off_remove()
  pad.uninstall()
})

test('an edit of the active stroke is not moved behind that stroke', async () => {
  const pad = new Pad()
  const rough = stroke(pad, 'shape:rough', rough_points)
  const tidy = stroke(pad, rough.id, tidy_points)
  assert(rough.typeName === 'shape' && rough.type === 'draw', 'fixture is ink')
  const open = { ...rough, props: { ...rough.props, isComplete: false } }
  pad.person('box', () => pad.store.put([open]))
  pad.remote([tidy], { sequence: 1, reverts: null })
  pad.store.put([{ ...tidy, x: 123 } as TLRecord])
  pad.answers = [{ kind: 'refused', message: 'Changed since.' }]
  await pad.press('undo')
  expect(pad.asked).toEqual([1])
  expect(pad.points(rough.id)).toEqual(tidy_points)
  expect(pad.notices).toEqual(['Changed since.'])
  pad.uninstall()
})

test('Undo never removes a stroke a peer has since changed', async () => {
  const pad = new Pad()
  const rough = stroke(pad, 'shape:rough', rough_points)
  pad.person('box', () => pad.store.put([rough]))
  pad.store.mergeRemoteChanges(() => pad.store.put([stroke(pad, rough.id, tidy_points)]))
  await pad.press('undo')
  expect(pad.points(rough.id)).toEqual(tidy_points)
  expect(pad.notices).toHaveLength(1)
  pad.uninstall()
})

test('placing revisions stays bounded, and a step taken back elsewhere moves to Redo', () => {
  let timeline = timeline_create(0)

  for (let sequence = 1; sequence <= 20; sequence += 1) {
    const counts = { undos: sequence, redos: 0 }
    timeline = timeline_arrived(timeline, { sequence, reverts: null }, null, counts).timeline
  }

  expect(timeline.undos.map((step) => step.sequence)).toEqual([13, 14, 15, 16, 17, 18, 19, 20])
  expect(timeline.undo_floor).toBe(12)
  expect(undo_next(timeline, 20)).toBe('agent')
  expect(undo_next(timeline, 21)).toBe('person')
  expect(redo_next(timeline, 0)).toBe('none')

  // A repeated or older marker changes nothing.
  const none = { undos: 0, redos: 0 }
  expect(timeline_arrived(timeline, { sequence: 20, reverts: null }, null, none)).toEqual({
    timeline,
    interruption: null,
  })

  // Another page took back the step on top: it is Redo's next step here, above what this
  // page had undone, and every step below is still Undo's.
  const counts = { undos: 30, redos: 2 }
  const undone = timeline_arrived(timeline, { sequence: 21, reverts: 20 }, null, counts)
  expect(undone.interruption).toBe(null)
  expect(undone.timeline.undos.map((step) => step.sequence)).toEqual([13, 14, 15, 16, 17, 18, 19])
  expect(undone.timeline.redos).toEqual([{ sequence: 21, at: 2 }])
  expect([undone.timeline.undo_floor, undone.timeline.redo_floor]).toEqual([12, 0])

  // The other page brought it back: Undo's top step again, as revision 22.
  const redone = timeline_arrived(undone.timeline, { sequence: 22, reverts: 21 }, null, counts)
  expect(redone.timeline.undos.at(-1)).toEqual({ sequence: 22, at: 30 })
  expect(redone.timeline.redos).toEqual([])

  // A step held here but not on top, taken back out of turn: the order is no longer known.
  const turned = timeline_arrived(timeline, { sequence: 21, reverts: 15 }, null, counts)
  expect(turned.interruption).toBe('out_of_order')
  expect([turned.timeline.undos, turned.timeline.undo_floor]).toEqual([[], 30])
  expect([turned.timeline.redo_floor, turned.timeline.seen]).toEqual([2, 21])

  // A revert of a step this page never held is a change like any other, on top of Undo.
  const foreign = timeline_arrived(timeline, { sequence: 21, reverts: 3 }, null, counts)
  expect(foreign.interruption).toBe(null)
  expect(foreign.timeline.undos.at(-1)).toEqual({ sequence: 21, at: 30 })
  expect([foreign.timeline.redos, foreign.timeline.redo_floor]).toEqual([[], 2])
})

// The board's side of a journey: its revisions in order, and the trail it writes with each
// (`native_trail_write`, as `native_scene.ts` calls it). A revision made while the pad is away
// is only listed; the pad hears of it with the next push it receives.
class Trail {
  readonly revisions: NativeMarker[] = []

  missed(reverts: number | null = null): number {
    this.revisions.push({ sequence: this.revisions.length + 1, reverts })
    return this.revisions.length
  }

  push(pad: Pad, records: TLRecord[], reverts: number | null = null, removed: string[] = []) {
    const marker = { sequence: this.revisions.length + 1, reverts }
    const trail = native_trail_write(this.revisions.slice(-native_trail_max), marker)
    this.revisions.push(marker)
    pad.remote(records, marker, trail, removed)
    return marker.sequence
  }
}

// The reported fault, as one journey. Before, the reconnect left Undo disabled with the box,
// the arrow and the note still on the board and nothing said. The expected order is written
// out here by hand, newest first, and each tap is checked against it.
test('revisions missed while away are placed in order; Undo walks all the way back', async () => {
  const pad = new Pad()
  const board = new Trail()
  const rough = stroke(pad, 'shape:rough', rough_points)
  const tidied = stroke(pad, rough.id, tidy_points)
  const label = (x: number) => stroke(pad, 'shape:label', tidy_points, x)
  pad.person('box', () => pad.store.put([rough]))
  board.push(pad, [tidied])
  pad.person('arrow', () => pad.store.put([stroke(pad, 'shape:arrow', rough_points, 400)]))

  // Away: a note that stays, and a dot drawn and undone, which Redo offers.
  pad.person('note', () => pad.store.put([stroke(pad, 'shape:note', rough_points, 700)]))
  pad.person('dot', () => pad.store.put([stroke(pad, 'shape:dot', rough_points, 900)]))
  await pad.press('undo')
  expect(pad.editor.getCanRedo()).toBe(true)

  // Meanwhile the agent adds a label (2) and moves it (3), and another page undoes the move
  // (4). The pad hears of all three at once, when it is back.
  board.missed()
  board.missed()
  expect(board.push(pad, [label(200)], 3)).toBe(4)
  expect(pad.notices).toEqual([])
  expect([pad.editor.getCanUndo(), pad.editor.getCanRedo()]).toEqual([true, true])

  // Redo is the other page's undone move, never the dot: the agent's label came after it.
  pad.answers = [{ kind: 'reverted', sequence: 5 }]
  await pad.press('redo')
  board.push(pad, [label(400)], 4)
  expect(pad.editor.getCanRedo()).toBe(false)
  expect(pad.points('shape:dot')).toBe(null)

  // Undo, newest first: the move again, the label, the note, the arrow, the tidy, the box.
  pad.answers = [{ kind: 'reverted', sequence: 6 }]
  await pad.press('undo')
  board.push(pad, [label(200)], 5)
  pad.answers = [{ kind: 'reverted', sequence: 7 }]
  await pad.press('undo')
  board.push(pad, [], 2, ['shape:label'])
  expect(pad.ids()).toEqual(['shape:arrow', 'shape:note', 'shape:rough'])
  await pad.press('undo')
  expect(pad.points('shape:note')).toBe(null)
  await pad.press('undo')
  expect(pad.points('shape:arrow')).toBe(null)
  expect(pad.points(rough.id)).toEqual(tidy_points)
  pad.answers = [{ kind: 'reverted', sequence: 8 }]
  await pad.press('undo')
  board.push(pad, [rough], 1)
  expect(pad.points(rough.id)).toEqual(rough_points)
  await pad.press('undo')
  expect(pad.shapes()).toEqual([])
  expect(pad.editor.getCanUndo()).toBe(false)
  expect(pad.asked).toEqual([4, 5, 2, 1])
  expect(pad.notices).toEqual([])
  pad.uninstall()
})

test('a step another page takes back or brings back moves here too', async () => {
  const pad = new Pad()
  const board = new Trail()
  const rough = stroke(pad, 'shape:rough', rough_points)
  const tidied = stroke(pad, rough.id, tidy_points)
  pad.person('box', () => pad.store.put([rough]))
  board.push(pad, [tidied])
  pad.person('arrow', () => pad.store.put([stroke(pad, 'shape:arrow', rough_points, 400)]))

  // Another page undoes the tidy. Nothing is said, and both of this page's strokes undo.
  board.push(pad, [rough], 1)
  expect(pad.notices).toEqual([])
  await pad.press('undo')
  await pad.press('undo')
  expect(pad.shapes()).toEqual([])
  expect([pad.asked, pad.editor.getCanUndo()]).toEqual([[], false])

  // Redo: the box and the arrow, undone here last, then the tidy the other page took back.
  await pad.press('redo')
  await pad.press('redo')
  expect(pad.points('shape:arrow')).toEqual(rough_points)
  pad.answers = [{ kind: 'reverted', sequence: 3 }]
  await pad.press('redo')
  board.push(pad, [tidied], 2)
  expect([pad.asked, pad.editor.getCanRedo()]).toEqual([[2], false])

  // This page undoes the tidy; the other page redoes it. It is Undo's next step here again.
  pad.answers = [{ kind: 'reverted', sequence: 4 }]
  await pad.press('undo')
  board.push(pad, [rough], 3)
  expect(pad.editor.getCanRedo()).toBe(true)
  board.push(pad, [tidied], 4)
  expect(pad.editor.getCanRedo()).toBe(false)
  pad.answers = [{ kind: 'reverted', sequence: 6 }]
  await pad.press('undo')
  expect(pad.asked).toEqual([2, 3, 5])
  expect(pad.notices).toEqual([])
  pad.uninstall()
})

test('the same tap on another page first settles this one as taken back', async () => {
  const stale: RevertAnswer = { kind: 'failed', message: 'A newer revision arrived.' }
  const gone: RevertAnswer = { kind: 'refused', message: 'Already taken back.' }

  for (const answer of [stale, gone]) {
    const pad = new Pad()
    const board = new Trail()
    const rough = stroke(pad, 'shape:rough', rough_points)
    pad.person('box', () => pad.store.put([rough]))
    board.push(pad, [stroke(pad, rough.id, tidy_points)])

    // Both pages tap Undo. The other's revert lands first, as the revision this one asked for.
    pad.answers = [answer]
    pad.editor.undo()
    board.push(pad, [rough], 1)
    await Promise.resolve()
    await Promise.resolve()
    expect(pad.notices).toEqual([])
    expect(pad.points(rough.id)).toEqual(rough_points)
    expect([pad.editor.getCanUndo(), pad.editor.getCanRedo()]).toEqual([true, true])
    await pad.press('undo')
    expect(pad.shapes()).toEqual([])
    pad.uninstall()
  }
})

test('history ends only past what the board retains, and says so without a tap', async () => {
  for (const missed_count of [native_trail_max, native_trail_max + 1]) {
    const pad = new Pad()
    const board = new Trail()
    const rough = stroke(pad, 'shape:rough', rough_points)
    pad.person('box', () => pad.store.put([rough]))

    for (let i = 1; i < missed_count; i++) board.missed()

    board.push(pad, [stroke(pad, 'shape:label', tidy_points, 400)])
    const covered = missed_count === native_trail_max
    expect(pad.notices).toEqual(covered ? [] : [missed_notice])
    expect(pad.editor.getCanUndo()).toBe(covered)
    expect(pad.asked).toEqual([])

    // Past the limit the box stays, and Undo starts again with the next stroke.
    pad.person('arrow', () => pad.store.put([stroke(pad, 'shape:arrow', rough_points, 700)]))
    await pad.press('undo')
    expect(pad.points('shape:arrow')).toBe(null)
    expect(pad.editor.getCanUndo()).toBe(covered)
    expect(pad.points(rough.id)).toEqual(rough_points)
    pad.uninstall()
  }
})

test('a trail that does not lead to its marker is not relied on', () => {
  const pad = new Pad()
  pad.person('box', () => pad.store.put([stroke(pad, 'shape:rough', rough_points)]))
  const marker = { sequence: 3, reverts: null }
  const broken = [
    { sequence: 1, reverts: null },
    { sequence: 3, reverts: null },
  ]
  pad.remote([], marker, broken)
  expect(pad.notices).toEqual([missed_notice])
  expect(pad.editor.getCanUndo()).toBe(false)
  pad.uninstall()
})

test('a held step taken back out of turn ends history with its own notice', () => {
  const pad = new Pad()
  const board = new Trail()
  pad.person('box', () => pad.store.put([stroke(pad, 'shape:rough', rough_points)]))
  board.push(pad, [stroke(pad, 'shape:one', tidy_points, 400)])
  board.push(pad, [stroke(pad, 'shape:two', tidy_points, 700)])
  board.push(pad, [], 1, ['shape:one'])
  expect(pad.notices).toEqual([order_notice])
  expect(pad.editor.getCanUndo()).toBe(false)
  expect(pad.ids()).toEqual(['shape:rough', 'shape:two'])
  pad.uninstall()
})

// A board that answers by itself, for the seeded walk: its shapes, its revisions with the
// records each changed, the eight it retains, and a revert refused when a record the revision
// touched is no longer as it left it. While the pad is away it hears nothing, and what it
// draws reaches the board on its return, over whatever the board holds, as a rebase does.
type Change = { id: string; before: TLRecord | null; after: TLRecord | null }
type Revision = NativeMarker & { reverted_by: number | null; changes: Change[] }

const away_notice = 'The computer did not answer. Try again.'

class Room {
  readonly shapes = new Map<string, TLRecord>()
  readonly revisions: Revision[] = []
  readonly offline = new Map<string, TLRecord | null>()
  readonly known = new Set<string>()
  away = false
  delivered = 0

  // The sync layer's own rule, not this history's: a record changed on the pad while away and
  // deleted on the board meanwhile comes back with the pad. No step anywhere made it.
  resurrected = false

  constructor(readonly pad: Pad) {
    pad.board = async (sequence, seen) => this.asked(sequence, seen)
  }

  // The pad's own change to one record, by a stroke or by its local Undo and Redo.
  person(id: string, record: TLRecord | null): void {
    if (this.away) this.offline.set(id, record)
    else if (record === null) this.shapes.delete(id)
    else this.shapes.set(id, record)

    if (!this.away) this.known.add(id)
  }

  write(changes: Change[], reverts: number | null): number {
    const sequence = this.revisions.length + 1

    for (const change of changes) {
      this.known.add(change.id)

      if (change.after === null) this.shapes.delete(change.id)
      else this.shapes.set(change.id, change.after)
    }

    const reverted = this.revisions.find((revision) => revision.sequence === reverts)

    if (reverted !== undefined) reverted.reverted_by = sequence

    this.revisions.push({ sequence, reverts, reverted_by: null, changes })

    if (!this.away) this.deliver()

    return sequence
  }

  inverse(sequence: number): Change[] | null {
    const retained = this.revisions.slice(-native_trail_max)
    const revision = retained.find((candidate) => candidate.sequence === sequence)

    if (revision === undefined || revision.reverted_by !== null) return null

    const same = (change: Change) => isEqual(this.shapes.get(change.id) ?? null, change.after)

    if (!revision.changes.every(same)) return null

    return revision.changes.map(({ id, before, after }) => ({ id, before: after, after: before }))
  }

  asked(sequence: number, seen: number): RevertAnswer {
    if (this.away || seen !== this.revisions.length) return { kind: 'failed', message: away_notice }

    // A connected pad knows what the board retains and what was taken back: it asks for neither.
    const target = this.revisions.slice(-native_trail_max).find((r) => r.sequence === sequence)
    assert(target !== undefined, `the pad asked for revision ${sequence}, which is not retained`)
    assert(target.reverted_by === null, `the pad asked for ${sequence}, already taken back`)

    const changes = this.inverse(sequence)

    if (changes === null) return { kind: 'refused', message: 'It has changed since. It stays.' }

    return { kind: 'reverted', sequence: this.write(changes, sequence) }
  }

  back(): void {
    this.away = false

    for (const [id, record] of this.offline) {
      if (record !== null && this.known.has(id) && !this.shapes.has(id)) this.resurrected = true

      this.person(id, record)
    }

    this.offline.clear()
    this.deliver()
  }

  deliver(): void {
    const head = this.revisions.at(-1)

    if (head === undefined || head.sequence === this.delivered) return

    const held = new Map(this.pad.shapes().map((shape) => [String(shape.id), shape]))
    const puts = [...this.shapes.values()].filter((s) => !isEqual(held.get(String(s.id)), s))
    const removed = [...held.keys()].filter((id) => !this.shapes.has(id))
    const before = this.revisions.slice(0, -1).slice(-native_trail_max)
    const marker = { sequence: head.sequence, reverts: head.reverts }
    this.pad.remote(puts, marker, native_trail_write(before, marker), removed)
    this.delivered = head.sequence
  }
}

function random_create(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

const walk_steps = 40
const walk_taps_max = 96
const step_names = [
  'draw',
  'draw',
  'move',
  'agent_add',
  'agent_move',
  'other_tap',
  'away_or_back',
  'undo',
  'undo',
  'redo',
]

// One seeded walk of strokes, agent edits, another page's taps, absences and this pad's taps.
class Walk {
  readonly pad = new Pad()
  readonly room = new Room(this.pad)
  private readonly random: () => number
  private person_steps = 0
  private made = 0

  constructor(readonly seed: number) {
    this.random = random_create(seed)
  }

  private pick(count: number): number {
    return Math.floor(this.random() * count)
  }

  private by_id(): Map<string, TLRecord> {
    return new Map(this.pad.shapes().map((shape) => [String(shape.id), shape]))
  }

  // History has ended somewhere, and the person was told why. A board out of reach is not that.
  private ended(): boolean {
    return this.pad.notices.some((text) => text !== away_notice)
  }

  private async settle(): Promise<void> {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  }

  private draw(record: TLRecord): void {
    this.made += 1
    this.pad.person(`gesture ${this.made}`, () => this.pad.store.put([record]))
    this.room.person(String(record.id), record)
    this.person_steps += 1
  }

  private moved(shape: TLRecord): TLRecord {
    return { ...shape, x: (shape as { x: number }).x + 7 } as TLRecord
  }

  private async tap(direction: 'undo' | 'redo'): Promise<void> {
    const { pad, seed } = this
    const offered = direction === 'undo' ? pad.editor.getCanUndo() : pad.editor.getCanRedo()

    if (!offered) return

    const [before, told, asked] = [this.by_id(), pad.notices.length, pad.asked.length]
    await pad.press(direction)
    await this.settle()
    const after = this.by_id()
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
      (id) => !isEqual(before.get(id), after.get(id)),
    )

    // No offered tap does nothing: it changes the drawing or says why it could not.
    expect([seed, changed.length > 0 || pad.notices.length > told]).toEqual([seed, true])

    // A step of the person's own reaches the board like a stroke, whatever is said after it.
    if (pad.asked.length !== asked || changed.length === 0) return

    for (const id of changed) this.room.person(id, after.get(id) ?? null)

    this.person_steps += direction === 'undo' ? -1 : 1
  }

  private agent(name: 'agent_add' | 'agent_move'): void {
    const { pad, room } = this

    if (name === 'agent_add') {
      this.made += 1
      const record = stroke(pad, `shape:a${this.made}`, tidy_points, 100 + this.made * 10)
      room.write([{ id: String(record.id), before: null, after: record }], null)
      return
    }

    const held = [...room.shapes.values()]
    const shape = held[this.pick(Math.max(1, held.length))]

    if (shape === undefined) return

    room.write([{ id: String(shape.id), before: shape, after: this.moved(shape) }], null)
  }

  // Another page taps: it takes back the newest revision still standing, if the board lets it.
  private other_tap(): void {
    const live = [...this.room.revisions].reverse().find((entry) => entry.reverted_by === null)
    const changes = live === undefined ? null : this.room.inverse(live.sequence)

    if (live !== undefined && changes !== null) this.room.write(changes, live.sequence)
  }

  private async step(name: string): Promise<void> {
    const { pad, room } = this
    const held = pad.shapes()

    if (name === 'draw') {
      this.draw(stroke(pad, `shape:p${this.made}`, rough_points, 100 + this.made * 10))
    } else if (name === 'move') {
      if (held.length > 0) this.draw(this.moved(held[this.pick(held.length)]!))
    } else if (name === 'agent_add' || name === 'agent_move') this.agent(name)
    else if (name === 'other_tap') this.other_tap()
    else if (name === 'away_or_back') {
      if (room.away) room.back()
      else room.away = true
    } else {
      assert(name === 'undo' || name === 'redo', 'every step is named')
      await this.tap(name)
    }

    await this.settle()
  }

  // Returns whether Undo then walked all the way back without history ever ending.
  async run(): Promise<boolean> {
    const { pad, room, seed } = this

    for (let step = 0; step < walk_steps; step++) {
      const name = step_names[this.pick(step_names.length)]!
      await this.step(name)

      if (process.env.TRACE) {
        const can = [pad.editor.getCanUndo(), pad.editor.getCanRedo()]
        console.log(step, name, room.away, pad.ids().join(','), can, pad.asked.length)
      }

      // What the pad shows is what the board holds whenever the pad is connected.
      if (!room.away) expect([seed, pad.ids()]).toEqual([seed, [...room.shapes.keys()].sort()])

      // The reported fault: Undo unavailable, nothing said, the person's strokes still there.
      if (!this.ended() && this.person_steps > 0) {
        expect([seed, step, pad.editor.getCanUndo()]).toEqual([seed, step, true])
      }
    }

    if (room.away) room.back()

    for (let i = 0; i < walk_taps_max && pad.editor.getCanUndo(); i++) await this.tap('undo')

    const whole = !this.ended() && !room.resurrected

    if (whole) expect([seed, pad.editor.getCanUndo(), pad.ids()]).toEqual([seed, false, []])

    if (whole) expect([seed, room.shapes.size]).toEqual([seed, 0])

    pad.uninstall()
    return whole
  }
}

// Replay one walk with `SEED=<seed> SEEDS=1 bun test native_history`, and `TRACE=1` to list it.
test('seeded: Undo never ends unsaid, no tap is spent for nothing, and walks back', async () => {
  const seeds_count = Number(process.env.SEEDS ?? 300)
  const seed_first = Number(process.env.SEED ?? 1)
  let whole_count = 0

  for (let seed = seed_first; seed < seed_first + seeds_count; seed++) {
    if (await new Walk(seed).run()) whole_count += 1
  }

  // Enough walks must reach the end uninterrupted, or the last check would prove little. Most
  // end sooner, and say so: a touched record changed, or a step grew too old for the board.
  if (process.env.SEED === undefined) expect(whole_count).toBeGreaterThan(seeds_count / 20)
})

test('a step the board has let go ends Undo as it comes up, not at a refused tap', async () => {
  const pad = new Pad()
  const board = new Trail()
  const label = (x: number) => stroke(pad, 'shape:label', tidy_points, x)
  pad.person('box', () => pad.store.put([stroke(pad, 'shape:rough', rough_points)]))

  for (let x = 1; x <= 5; x++) board.push(pad, [label(x * 100)])

  // Each Undo is itself a revision the board keeps. After four, the first edit is the ninth
  // newest, and the board keeps eight: the fourth tap is told, and no fifth is asked for.
  for (let undone = 1; undone <= 4; undone++) {
    expect([pad.notices, pad.editor.getCanUndo()]).toEqual([[], true])
    pad.answers = [{ kind: 'reverted', sequence: 5 + undone }]
    await pad.press('undo')
    board.push(pad, [label((5 - undone) * 100)], 6 - undone)
  }

  expect(pad.asked).toEqual([5, 4, 3, 2])
  expect(pad.notices).toEqual([expired_notice])
  expect(pad.editor.getCanUndo()).toBe(false)

  // What was undone is recent enough to bring back, newest revert first.
  expect(pad.editor.getCanRedo()).toBe(true)
  pad.answers = [{ kind: 'reverted', sequence: 10 }]
  await pad.press('redo')
  expect(pad.asked).toEqual([5, 4, 3, 2, 9])
  pad.uninstall()
})
