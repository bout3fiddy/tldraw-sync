// The native shared scene of one board: the sync room's own records, which the person and the
// agent both edit, and the journal of the agent's revisions (`native_edit_revision.ts`). A
// board is native exactly when its directory holds `native.journal`, written when the board was
// created; a board made before is left as it was, with its Agent canvas.
//
// The host edits with its binding; the iPad's Undo and Redo revert one revision through its
// pairing. Each runs alone, in order, and is acknowledged only once the room and the journal
// are both on disk. The push that applies a revision also records it in the document's meta
// (`native_marker_key`), so the iPad orders it among the person's own edits, and the trail of
// retained revisions (`native_trail_key`), so an iPad that was away can place what it missed.
//
// A retried request names the same request id. It is answered from the journal while the
// revision is retained. Once it may have expired, it is refused rather than applied twice: the
// request names the journal's `base_sequence` it read, and any revision it made is no older.

import type { TLSocketRoom } from '@tldraw/sync-core'
import { TLDOCUMENT_ID, type TLRecord } from '@tldraw/tlschema'
import { request_page_valid, type BoardEvent } from '../shared/whiteboard'
import type { BoardMember } from '../shared/board_member'
import { assert, AssertionError } from '../shared/assert'
import {
  native_marker_key,
  native_trail_key,
  native_trail_max,
  native_trail_write,
  type NativeMarker,
} from '../shared/native_scene'
import {
  revision_hashes,
  revision_journal_create,
  revision_journal_decode,
  revision_journal_encode,
  revision_marker,
  revision_settle,
  revision_write,
  type RevisionAction,
  type RevisionConflict,
  type RevisionEntry,
  type RevisionJournal,
  type RevisionMarker,
  type RevisionMinted,
  type RevisionMissing,
  type RevisionPlan,
  type RevisionWriteResult,
  revisions_retained_max,
} from './native_edit_revision'
import type { EditDefaults } from './native_edit_fill'
import { record_schema_problem } from './canvas_records'
import { record_hash, room_view_create, type SceneRecord } from './native_room_view'
import { controls_project, controls_snapshot, type ControlsEdit } from './native_view_edit'
import type { SceneRequest, SceneStore } from './native_scene_request'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

export type NativeEdit = {
  readonly author?: BoardMember
  readonly request_id: string
  readonly base_sequence: number
  readonly request: SceneRequest
  // Decide the edit and write nothing.
  readonly dry?: boolean
  // What fills in the fields an edit leaves out; without it records are taken as sent.
  readonly defaults?: EditDefaults
}

// A decided edit names the base_sequence a following one may give, and a written or replayed
// one the hash of each record it put, so the next edit needs no scene read in between.
export type NativeOutcome =
  | {
      readonly kind: 'written' | 'replayed'
      readonly sequence: number
      readonly reverts: number | null
      readonly minted: readonly RevisionMinted[]
      readonly hashes: Readonly<Record<string, string>>
      readonly base_sequence: number
    }
  | { readonly kind: 'unchanged' | 'checked'; readonly base_sequence: number }
  | {
      readonly kind: 'refused'
      readonly conflicts: readonly RevisionConflict[]
      readonly conflicts_count: number
      readonly missing: readonly RevisionMissing[]
      readonly missing_count: number
    }
  | { readonly kind: 'already_reverted'; readonly sequence: number }
  | {
      readonly kind:
        | 'expired'
        | 'unknown'
        | 'replay_expired'
        | 'base_unknown'
        | 'request_id_reused'
        | 'not_authorized'
        | 'too_large'
        | 'diverged'
        | 'stale_history'
    }
  | { readonly kind: 'rejected'; readonly reason: string }
  | { readonly kind: 'unavailable'; readonly reason: string }

export type NativeSceneRead = {
  readonly view_controls: ControlsEdit | null
  readonly base_sequence: number
  readonly records: readonly SceneRecord[]
  readonly hashes: Readonly<Record<string, string>>
}

const journal_file = 'native.journal'
const journal_label = '-'
const scene_type_names = ['page', 'shape', 'binding']

// Writers share one room queue. Refuse excess concurrent edits rather than growing a backlog.
const writes_queued_max = 16

assert(native_trail_max === revisions_retained_max, 'the trail names every retained revision')

type Room = Pick<
  TLSocketRoom<TLRecord, never>,
  'getCurrentSnapshot' | 'getRecord' | 'updateStore' | 'getCurrentDocumentClock'
>

export class NativeScene {
  private tail: Promise<unknown> = Promise.resolve()
  private queued = 0
  private writer: string | null = null
  private recovery_needed = false

  private constructor(
    private readonly disk: Disk,
    private readonly room: Room,
    private journal: RevisionJournal,
    private readonly room_save: () => void,
  ) {}

  // A new native board's journal, written before the board is listed, so no listed board is
  // ever half native. Ids are random per board: one board's minted ids never name another's.
  static create_file(disk: Disk, ids: { room_epoch: string; id_namespace: string }): void {
    assert(disk.read(journal_file) === null, 'a board becomes native only when it is new')

    const journal = revision_journal_create({ ...ids, document_clock: 0 })
    journal_save(disk, journal)
    assert(disk.read(journal_file) !== null, 'the native journal was saved')
  }

  // Every record the journal could still put back: both sides of each retained change.
  records_retained(): SceneRecord[] {
    assert(this.journal.entries.length <= revisions_retained_max, 'the journal is bounded')
    const records = journal_records(this.journal)
    assert(records.every((record) => typeof record.id === 'string'), 'records are named')
    return records
  }

  // Settle a pending revision left by a crash before anyone connects.
  static open(
    disk: Disk,
    room: Room,
    room_save: () => void,
    journal: RevisionJournal,
  ): NativeScene {
    const scene = new NativeScene(disk, room, journal, room_save)
    const problem = journal.pending === null ? null : scene.recover()

    if (problem !== null) throw new StorageError(`native.journal cannot be settled: ${problem}`)

    assert(scene.journal.pending === null, 'an opened native scene has nothing pending')
    return scene
  }

  idle(): boolean {
    assert(this.queued >= 0 && this.queued <= writes_queued_max, 'outstanding writes are bounded')
    return this.queued === 0
  }

  get revision(): number {
    const sequence = this.journal.sequence_next - 1
    assert(Number.isSafeInteger(sequence) && sequence >= 0, 'revision is an exact edit count')
    return sequence
  }

  // An answer may be on a page the agent made, far from the page the person asked from.
  // Look back only through this agent's edits while the request was open.
  answer_page(event: BoardEvent, end = event.revision_answered): string | undefined {
    const start = event.revision_sent

    if (start === undefined || end === undefined || start >= end) return undefined

    if (event.canvas_page !== undefined) return event.canvas_page

    const entries = this.journal.entries
    assert(entries.length <= revisions_retained_max, 'the search is bounded')

    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]!

      if (entry.sequence <= start) break
      if (entry.sequence > end || entry.reverts !== null) continue
      if ((entry.author?.id ?? 'initial') !== (event.claim?.id ?? 'initial')) continue

      const page = this.edit_page(entry)

      if (page !== undefined) return page
    }

    return event.page
  }

  private edit_page(entry: RevisionEntry): string | undefined {
    const created = entry.changes.find((c) => !c.before && c.after?.typeName === 'page')

    if (created && request_page_valid(created.id)) return created.id

    // A changed shape may sit inside a group or a frame. Stop at a missing or cyclic parent.
    const seen = new Set<string>()
    for (const { after } of entry.changes) {
      if (after?.typeName !== 'shape') continue

      let parent = after.parentId
      while (typeof parent === 'string' && !seen.has(parent)) {
        if (request_page_valid(parent)) return parent

        seen.add(parent)
        const record = this.room.getRecord(parent)
        parent = record?.typeName === 'shape' ? record.parentId : undefined
      }
    }
    return undefined
  }

  scene_read(): NativeSceneRead {
    const records: SceneRecord[] = []
    let view_controls: ControlsEdit | null = null
    const hashes: Record<string, string> = {}

    for (const document of this.room.getCurrentSnapshot().documents) {
      const record = document.state as unknown as SceneRecord

      if (record.id === TLDOCUMENT_ID) {
        const image = controls_project(record)
        view_controls = image && controls_snapshot(image)
      }

      if (!scene_type_names.includes(record.typeName)) continue

      records.push(record)
      hashes[record.id] = record_hash(record)
    }

    assert(records.length === Object.keys(hashes).length, 'every record has one hash')
    return { base_sequence: this.journal.sequence_next, records, hashes, view_controls }
  }

  writing(member: string) {
    return this.writer === member
  }

  edit(edit: NativeEdit, authorized: () => boolean): Promise<NativeOutcome> {
    assert(edit.base_sequence >= 1, 'a base sequence was validated')

    return this.serialized(async () => {
      if (!authorized()) return { kind: 'not_authorized' }

      const window = replay_window(this.journal, edit)

      if (window !== null) return { kind: window }

      const action: RevisionAction = {
        kind: 'edit',
        author: edit.author,
        request_id: edit.request_id,
        request: edit.request,
        defaults: edit.defaults,
      }

      // A prepared intent must settle before the operator revokes this writer. Requests still
      // queued behind it recheck their own binding, not this one, before preparing an intent.
      assert(this.writer === null, 'only one prepared intent can be writing')
      this.writer = edit.author?.id ?? 'initial'
      let result: RevisionWriteResult

      try {
        result = await this.write(action, edit.dry === true)
      } finally {
        assert(this.writer === (edit.author?.id ?? 'initial'), 'the write never changes owners')
        this.writer = null
      }

      if (result.kind !== 'replayed') return outcome(result)

      // The ids and hashes the revision gave, as it wrote them: the records may have changed
      // since, and an edit from these hashes is then refused as stale.
      const entry = this.journal.entries.find((candidate) => candidate.sequence === result.sequence)
      assert(entry !== undefined, 'a replayed revision is retained')
      const minted = minted_replayed(entry, edit.request)
      return { ...outcome(result), minted, hashes: revision_hashes(entry) }
    })
  }

  revert(
    sequence: number,
    seen: number | undefined,
    authorized: () => boolean,
  ): Promise<NativeOutcome> {
    assert(Number.isSafeInteger(sequence) && sequence >= 1, 'a sequence was validated')

    return this.serialized(async () => {
      if (!authorized()) return { kind: 'not_authorized' }

      // A disjoint later edit passes record CAS but is still the newer Undo step.
      if (seen !== undefined && seen !== this.revision) return { kind: 'stale_history' }

      return outcome(await this.write({ kind: 'revert', sequence }))
    })
  }

  // Writes run one at a time, in arrival order. A full queue is refused, never grown.
  private serialized(work: () => Promise<NativeOutcome>): Promise<NativeOutcome> {
    if (this.queued === writes_queued_max) {
      return Promise.resolve({ kind: 'unavailable', reason: 'busy' })
    }

    this.queued += 1
    assert(this.queued <= writes_queued_max, 'queued writes are bounded')
    const run = this.tail.then(async (): Promise<NativeOutcome> => {
      if (this.recovery_needed) {
        const problem = this.recover()

        if (problem !== null) return { kind: 'unavailable', reason: problem }
      }

      try {
        return await work()
      } catch (error) {
        if (error instanceof AssertionError) throw error

        assert(this.recovery_needed, 'a failed save leaves the scene to recover')
        return { kind: 'unavailable', reason: 'storage_failure' }
      }
    })
    this.tail = run
      .catch(() => undefined)
      .finally(() => {
        this.queued -= 1
      })
    return run
  }

  private async write(action: RevisionAction, dry = false): Promise<RevisionWriteResult> {
    assert(!this.recovery_needed, 'a write starts from a settled journal')
    assert(this.journal.pending === null, 'a write starts with nothing pending')
    assert(!dry || action.kind === 'edit', 'only an edit is tried dry')

    try {
      const result = await revision_write({
        room: this.room,
        room_epoch: this.journal.room_epoch,
        journal: this.journal,
        action,
        saver: { save: (journal) => journal_save(this.disk, journal) },
        annotate: (store, entry) => marker_put(store, this.journal, entry),
        room_save: this.room_save,
        ...(dry && { check: plan_fits }),
      })
      assert(!dry || result.journal === this.journal, 'a dry run leaves the journal alone')
      this.journal = result.journal
      this.recovery_needed = result.journal.pending !== null
      return result
    } catch (error) {
      if (error instanceof AssertionError) throw error

      // A save failed somewhere: what is on disk, not what is in memory, decides what happened.
      this.recovery_needed = true
      throw error
    }
  }

  // Reads the journal back from disk, saves the room, then settles any pending revision from
  // the room. Returns why it cannot, and stays in need of recovery.
  private recover(): string | null {
    try {
      const journal = journal_read(this.disk)

      if (journal === null) return 'native.journal is missing'

      if (journal.pending !== null) this.room_save()

      const view = room_view_create(this.room.getCurrentSnapshot(), journal.room_epoch)

      if (!view.ok) return view.reason

      const settled = revision_settle(journal, view.view, 'observe')

      if (!settled.ok) return settled.problem

      if (journal.pending !== null) journal_save(this.disk, settled.journal)

      this.journal = journal.pending === null ? journal : settled.journal
      this.recovery_needed = false
      assert(this.journal.pending === null, 'recovery settles what was pending')
      return null
    } catch (error) {
      if (error instanceof AssertionError) throw error

      // Said in a word: the message may name a path, and a paired pad hears the reason.
      this.recovery_needed = true
      return error instanceof StorageError ? 'storage_damaged' : 'storage_failure'
    }
  }
}

// A request the journal no longer remembers is answered only when it provably never ran: every
// revision it could have made is at or after its base, and all of those are still retained.
function replay_window(
  journal: RevisionJournal,
  edit: NativeEdit,
): 'replay_expired' | 'base_unknown' | null {
  assert(journal.pending === null, 'the window is read from a settled journal')

  if (edit.base_sequence > journal.sequence_next) return 'base_unknown'

  if (
    journal.entries.some(
      (entry) =>
        entry.request_id === edit.request_id &&
        (entry.author?.id ?? 'initial') === (edit.author?.id ?? 'initial'),
    )
  )
    return null

  const oldest = journal.entries[0]?.sequence ?? journal.sequence_next
  assert(oldest <= journal.sequence_next, 'retained revisions are in the past')
  return edit.base_sequence < oldest ? 'replay_expired' : null
}

// The adds of an edit are its first changes, in request order, so a replay names the same ids.
function minted_replayed(entry: RevisionEntry, request: SceneRequest): RevisionMinted[] {
  const added = entry.changes.filter((change) => change.before === null)
  assert(added.length === request.adds.length, 'a replayed edit added what the request asks')

  const minted = request.adds.map((record, index) => {
    const change = added[index]
    assert(change !== undefined, 'every add has its change')
    return { placeholder: record.id, id: change.id }
  })
  assert(minted.length === request.adds.length, 'every placeholder is named')
  return minted
}

// Whether the room would take a plan's records, or why it would not: it checks every put
// against the tldraw schema and refuses the whole push when one fails.
function plan_fits(plan: RevisionPlan): string | null {
  assert(plan.entry.changes.length >= 1, 'a plan writes something')
  const puts = plan.entry.changes.flatMap((change) => change.after ?? [])
  assert(puts.length <= plan.entry.changes.length, 'a change puts at most one record')

  for (const record of puts) {
    if (!['shape', 'binding'].includes(record.typeName)) continue

    const problem = record_schema_problem(record as unknown as TLRecord)

    if (problem !== null) return problem
  }

  return null
}

function outcome(result: RevisionWriteResult): NativeOutcome {
  const plan = result.plan
  const base_sequence = result.journal.sequence_next

  if (result.kind === 'written') {
    assert(plan !== null && plan.kind === 'planned', 'a written revision was planned')
    assert(result.sequence === plan.plan.entry.sequence, 'the sequence is the planned one')
    const { sequence, reverts } = plan.plan.entry
    const hashes = revision_hashes(plan.plan.entry)
    return { kind: 'written', sequence, reverts, minted: plan.plan.minted, hashes, base_sequence }
  }

  if (result.kind === 'replayed') {
    assert(result.sequence !== null, 'a replay names its revision')
    const sequence = result.sequence
    return { kind: 'replayed', sequence, reverts: null, minted: [], hashes: {}, base_sequence }
  }

  if (result.kind === 'refused') {
    assert(plan !== null && plan.kind === 'refused', 'a refusal has its conflicts')
    const { conflicts, conflicts_count, missing, missing_count } = plan
    return { kind: 'refused', conflicts, conflicts_count, missing, missing_count }
  }

  if (result.kind === 'already_reverted') {
    assert(result.sequence !== null, 'an earlier revert is named')
    return { kind: 'already_reverted', sequence: result.sequence }
  }

  if (result.kind === 'unchanged' || result.kind === 'checked') {
    return { kind: result.kind, base_sequence }
  }

  if (result.kind === 'rejected') {
    assert(result.rejected !== undefined, 'a rejected record has its reason')
    return { kind: 'rejected', reason: result.rejected }
  }

  if (result.kind === 'unavailable') return unavailable(result)

  return { kind: result.kind }
}

function unavailable(result: RevisionWriteResult): NativeOutcome {
  assert(result.kind === 'unavailable', 'only an unavailable result is described here')

  const plan = result.plan
  const problem = plan !== null && plan.kind === 'unavailable' ? plan.problem : null

  if (problem === 'request_id_reused') return { kind: 'request_id_reused' }

  if (problem === 'revision_too_large') return { kind: 'too_large' }

  return { kind: 'unavailable', reason: problem ?? result.room_problem ?? 'the room is unreadable' }
}

// Runs inside the revision's own push: the marker lands at the same clock as its records, and
// recovery reads it back as evidence the push was applied. The trail beside it is for pages
// only: it is written from the journal as it was before this revision, and never read back.
function marker_put(store: SceneStore<TLRecord>, journal: RevisionJournal, entry: RevisionEntry) {
  const document = store.get(TLDOCUMENT_ID)
  assert(document !== null && document.typeName === 'document', 'a board has its document')
  assert(journal.entries.every((retained) => retained.sequence < entry.sequence), 'newest last')

  const marker: NativeMarker & RevisionMarker = revision_marker(journal.room_epoch, entry)
  const trail = [...native_trail_write(journal.entries, entry)]
  const meta = { ...document.meta, [native_marker_key]: marker, [native_trail_key]: trail }
  store.put({ ...document, meta })
}

// Read without settling: activation must not mutate any board while checking the root.
export function journal_read(disk: Disk): RevisionJournal | null {
  const bytes = disk.read(journal_file)

  if (bytes === null) return null

  const decoded = envelope_decode(bytes, 'native')

  if (!decoded.ok) throw new StorageError(`native.journal is damaged: ${decoded.reason}`)

  let text: string

  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload)
  } catch {
    throw new StorageError('native.journal is damaged: it is not UTF-8')
  }

  const journal = revision_journal_decode(text)

  if (!journal.ok) throw new StorageError(`native.journal is damaged: ${journal.reason}`)

  assert(journal.journal.entries.length <= revisions_retained_max, 'a read journal is bounded')
  return journal.journal
}

export function journal_records(journal: RevisionJournal): SceneRecord[] {
  const entries = journal.pending ? [...journal.entries, journal.pending.entry] : journal.entries
  const sides = entries.flatMap((entry) => entry.changes.flatMap((c) => [c.before, c.after]))
  assert(entries.length <= revisions_retained_max + 1, 'retained revisions are bounded')
  assert(sides.length % 2 === 0, 'every change has a before and an after')
  return sides.filter((record) => record !== null)
}

function journal_save(disk: Disk, journal: RevisionJournal): void {
  const payload = new TextEncoder().encode(revision_journal_encode(journal))
  disk.write_atomic(
    journal_file,
    envelope_encode({ kind: 'native', label: journal_label, payload }),
  )
  assert(payload.byteLength > 0, 'a journal is never empty')
}
