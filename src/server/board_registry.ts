// The board sessions: which boards exist, what each is called, and which are open in memory.
// Every board is a whole `Board` of its own, with its own sync room, journal, chat and image,
// so nothing one page or agent does to a board can reach another. There is no active board on
// the server: every request names the board it is about.
//
// The registry is a small file in the data directory, written whole and atomically, before the
// change it records is served. A missing registry is safe only on a fresh root. Never invent a
// list that might hide an existing board, its history or a binding.
//
// Boards are opened on first use, and closed again once nobody has used one for ten minutes
// (`boards_close_idle`). Every listed board has a place in memory, so the list's own limit
// bounds them and none is refused for want of one. What Home shows of a closed board is kept
// (board_summary.ts), so that Home never opens a board to show it.

import { createHmac } from 'node:crypto'
import { BoardEvents, handoff_change_max, type HandoffCut } from './board_events'
import {
  initial_member,
  member_chat,
  member_label_valid,
  member_valid,
  type BoardMember,
} from '../shared/board_member'
import { rosters_read, roster_size, roster_bytes_max, type Rosters } from './board_members'
import { scoped_key } from './whiteboard_keys'
import { assert, AssertionError } from '../shared/assert'
import {
  board_default_id,
  board_id_pattern,
  board_name_clean,
  board_namers,
  type BoardSession,
} from '../shared/board_session'
import {
  project_height,
  project_id_pattern,
  project_of,
  project_path,
  project_placed,
  projects_consistent,
  projects_removed,
  projects_within,
  arranged_consistent,
  board_placed,
  boards_loose,
  boards_rearranged,
  project_placed_at,
  projects_in,
  type BoardProject,
} from '../shared/board_project'
import {
  board_name_length_max,
  board_projects_count_max,
  board_sessions_count_max,
  project_depth_max,
} from '../shared/constants'
import { credential_pattern, owner_pattern } from '../shared/whiteboard'
import type { Time } from '../shared/time'
import { Board } from './board'
import { board_summary, type BoardSummary } from './board_summary'
import { FollowStore } from './follow_store'
import { TodoStore } from './todo_store'
import { generation_valid } from '../shared/generation'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

export type RegistryEnvironment = {
  readonly time: Time

  // The data directory: the registry and the default board's files.
  readonly disk: Disk

  // The directory of a board other than the default one. Called only when it is opened.
  disk_board(id: string): Disk

  disk_remove(id: string): void
  disk_exists(id: string): boolean
  root_unused(): boolean

  // A new random id of sixteen hex digits. Replaceable, so a simulation can be replayed.
  id_create(): string
}

export type BoardLookup = { kind: 'board'; board: Board } | BoardLookupFailure
export type BoardLookupFailure =
  { kind: 'not_found' } | { kind: 'damaged'; message: string }

export type CreateResult = { kind: 'created'; session: BoardSession } | { kind: 'full' }
export type LinkResult = CreateResult
export type RenameResult = { kind: 'renamed'; session: BoardSession } | { kind: 'not_found' }

export type ProjectResult =
  | { kind: 'project'; project: BoardProject }
  | { kind: 'full' }
  | { kind: 'not_found' }
  | { kind: 'stale' }
  | { kind: 'too_deep' }

// A project moved into itself, or into a project inside it, is `inside`.
export type ProjectMoveResult = ProjectResult | { kind: 'inside' }
export type MoveResult =
  | { kind: 'moved'; project: BoardProject | null }
  | { kind: 'not_found' }
  | { kind: 'stale' }
  | { kind: 'home' }

const file_name = 'sessions.registry'
const attached_format = 'tldraw-sync.sessions.v5'
const members_format = 'tldraw-sync.sessions.v7'
const interrupted_format = 'tldraw-sync.sessions.v6'

// A registry that holds projects, or an order a person gave their boards, says so in its
// format, and names in `base` the format it would otherwise have. A daemon from before
// either refuses the file instead of writing it back without them. With neither the file is
// exactly what it was before.
const projects_format = 'tldraw-sync.sessions.v9'

// Projects inside projects: a project in another names it as its `parent`. A registry with
// none is written in the projects format, byte for byte as before.
const nested_format = 'tldraw-sync.sessions.v10'

// The first projects format: a project kept one board on top and listed the rest newest
// first. It is read into the order it showed, and never written.
const kept_format = 'tldraw-sync.sessions.v8'

// `pairing` names the owner a retired chat credential was signed for. Registries keep it so
// that older and newer daemons read and write the same assignment history.
type Term = { epoch: string; pairing: string; cut?: HandoffCut }
type Terms = ReadonlyMap<string, Term>
type Confirmation = { revision?: unknown; leave?: unknown; displace?: unknown; interrupt?: unknown }
const native_format = 'tldraw-sync.sessions.v4'
const registry_format = 'tldraw-sync.sessions.v3'
const permanent_home_format = 'tldraw-sync.sessions.v2'
const legacy_format = 'tldraw-sync.sessions.v1'
const label = '-'

// Ten random hex digits plus a non-repeating allocation number. Addresses are public;
// host and event credentials remain separate secrets. Never wrap the allocation number.
const allocation_max = 0xffffff
type Allocation = { serial: number; legacy: readonly string[] }
const allocation_initial = (): Allocation => ({ serial: 0, legacy: [] })

// A board nobody has used for this long is closed (`boards_close_idle`).
export const board_idle_close_ms = 10 * 60_000

function without_deleted<T>(records: ReadonlyMap<string, T>, deleted: string | null) {
  if (deleted === null || !records.has(deleted)) return records

  const next = new Map(records)
  next.delete(deleted)
  assert(next.size === records.size - 1, 'deletion retires only this board')
  assert(!next.has(deleted), 'the deleted board retains no authority')
  return next
}

export class BoardRegistry {

  // Open boards, least recently used first: a lookup moves its board to the end.
  private readonly boards = new Map<string, Board>()

  // When each open board was last asked for, or last found in use.
  private readonly used_ms = new Map<string, number>()

  // What Home shows of each board closed since the start, until it opens again.
  private readonly summaries = new Map<string, BoardSummary>()
  private readonly reconcile_needed = new Set<string>()
  private readonly listener_activity = new Map<string, number>()
  private registry_writes = 0
  private readonly listeners = new Map<string, (detached: boolean) => void>()
  private readonly listener_joined = new Map<string, number>()

  subscribe(session: string, notify: (detached: boolean) => void, member = 'initial') {
    assert(
      this.members(session).some((m) => m.id === member),
      'only current members subscribe',
    )
    const id = `${session}:${member}`

    if (this.listeners.size >= board_sessions_count_max) return null

    if (this.listeners.has(id)) return null

    this.listeners.set(id, notify)
    this.listener_joined.set(id, this.now_ms())
    assert(this.listeners.size <= board_sessions_count_max, 'subscriptions fit the service budget')
    assert(this.listening(session, member), 'a subscriber is listening')
    this.listeners_told(session)
    return () => {
      if (this.listeners.get(id) !== notify) return

      this.listeners.delete(id)
      this.listener_joined.delete(id)
      assert(!this.listening(session, member), 'one that left is not listening')
      this.listeners_told(session)
    }
  }

  // The board's readers see who is listening; one only in memory has readers to tell.
  private listeners_told(session: string): void {
    const board = this.boards.get(session)
    assert(board === undefined || board.session === session, 'a board hears of its own only')
    board?.events.listeners_changed()
  }

  requests_ready(session: string): void {

    // Notify subscribed consumers in admission order, not members in roster order. A busy
    // listener has no credit; a wake competes only after its private socket connects.
    const prefix = `${session}:`

    for (const [lane, notify] of this.listeners) {
      if (lane.startsWith(prefix)) notify(false)
    }
  }

  private detach(session: string, member = 'initial'): void {
    const id = `${session}:${member}`
    const notify = this.listeners.get(id)
    this.listeners.delete(id)
    this.listener_joined.delete(id)
    notify?.(true)
    assert(!this.listeners.has(id), 'a displaced writer cannot subscribe during revocation')

    if (notify) this.listeners_told(session)
  }

  listener_seen(id: string): void {
    assert(this.members(id).length > 0, 'only authenticated activity invalidates recovery')
    const next = (this.listener_activity.get(id) ?? 0) + 1
    assert(Number.isSafeInteger(next), 'listener activity cannot wrap')
    this.listener_activity.set(id, next)
  }

  private constructor(
    private readonly environment: RegistryEnvironment,
    readonly generation: string | null,
    private sessions: readonly BoardSession[],
    private owners: ReadonlyMap<string, string>,
    private allocation: Allocation,
    private pending: string | null,
    private saved: Uint8Array | null,
    private terms: Terms,
    private rosters: Rosters,
    private filed: readonly BoardProject[],
    private arranged: readonly string[],
    private readonly incarnation = environment.id_create(),
    readonly follow = new FollowStore(environment.disk),
    readonly todos = new TodoStore(environment.disk),
  ) {}

  // The time by the boards' own clock, which a simulation keeps.
  now_ms(): number {
    const now_ms = this.environment.time.now_ms()
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'the clock reads a time')
    return now_ms
  }

  // Reads the registry and opens the default board. Damage to either is a StorageError: the
  // caller refuses to start, as it does for a damaged board.
  static open(environment: RegistryEnvironment): BoardRegistry {
    const bytes = environment.disk.read(file_name)
    const state: RegistryState =
      bytes === null
        ? {
            sessions: [session_default()],
            owners: new Map(),
            allocation: allocation_initial(),
            pending: null,
          }
        : registry_read(bytes)
    const marker = environment.disk.read('native.generation')
    const generation = marker === null ? null : new TextDecoder().decode(marker).replace(/\n$/, '')

    if (generation !== null && !generation_valid(generation)) {
      throw new StorageError('Invalid native.generation. Restore the root marker.')
    }

    if (state.generation && state.generation !== generation) {
      throw new StorageError('Native generation does not match the registry. Restore the marker.')
    }

    const registry = new BoardRegistry(
      environment,
      generation,
      state.sessions,
      state.owners,
      state.allocation,
      state.pending,
      bytes,
      state.terms ?? new Map(),
      state.rosters ?? new Map(),
      state.projects ?? [],
      state.arranged ?? [],
    )

    const key = environment.disk.read('whiteboard.key')

    if (key === null && (state.owners.size !== 0 || state.rosters?.size)) {
      throw new StorageError('Linked native root is missing its original whiteboard key.')
    }

    if (key !== null && !credential_pattern.test(new TextDecoder().decode(key))) {
      throw new StorageError('Invalid whiteboard machine key.')
    }

    registry.prepare_rooms(generation !== null && !state.generation)

    registry.cleanup()

    if (registry.find(board_default_id) !== null) {
      const board = Board.open({ time: environment.time, disk: environment.disk })
      registry.boards.set(board_default_id, board)
    }

    assert(registry.pending === null, 'retired files are cleaned before serving')
    assert(registry.boards.size <= 1, 'only the default board opens at start')
    return registry
  }

  private prepare_rooms(activating: boolean): void {
    const env = this.environment
    assert(this.boards.size === 0, 'preflight precedes all room mutations')
    assert(!activating || this.generation !== null, 'only an explicit marker can pin a fence')

    if (activating && this.pending !== null) {
      throw new StorageError('Finish pending cleanup before activation.')
    }

    if (this.saved === null) {
      if (!env.root_unused()) throw new StorageError('Missing registry in nonempty native root.')

      assert(this.sessions.length === 1, 'bootstrap lists exactly one room')
      assert(this.sessions[0]?.id === board_default_id, 'bootstrap initializes the home directory')
      Board.initialize_native(env.disk, env.id_create(), env.id_create())
    } else {
      for (const { id } of this.sessions) {
        if (id !== board_default_id && !env.disk_exists(id)) {
          throw new StorageError(`Missing native directory for ${id}.`)
        }

        const disk = id === board_default_id ? env.disk : env.disk_board(id)
        Board.verify_native(disk, activating)
      }
    }

    // Pin a new fence only after every listed room passes its read-only check.
    if (this.saved === null || activating) this.commit(this.sessions)
  }

  list(): readonly BoardSession[] {
    assert(this.sessions.length <= board_sessions_count_max, 'sessions are bounded')
    assert(this.owners.size <= this.sessions.length, 'only listed boards can be owned')
    return this.sessions
  }

  find(id: string): BoardSession | null {
    assert(id.length > 0, 'an id is not empty')
    const session = this.sessions.find((candidate) => candidate.id === id) ?? null
    assert(session === null || board_id_pattern.test(session.id), 'a listed id is well formed')
    return session
  }

  owner(id: string): string | null {
    const owner = this.owners.get(id) ?? null
    assert(owner === null || this.find(id) !== null, 'only listed boards have owners')
    assert(owner === null || id !== board_default_id, 'personal default ink is never claimed')
    return owner
  }

  listening(session: string, member: string) {
    return this.listeners.has(`${session}:${member}`)
  }

  listener_since_ms(session: string, member: string): number {
    const since = this.listener_joined.get(`${session}:${member}`) ?? 0
    assert(Number.isSafeInteger(since) && since >= 0, 'listener join time is valid')
    assert(since === 0 || this.listening(session, member), 'join time matches live listener')
    return since
  }

  managed(id: string) {
    return this.rosters.has(id)
  }

  members(id: string): readonly BoardMember[] {
    const extra = this.rosters.get(id)?.members ?? []
    return this.owners.has(id) ? [initial_member, ...extra] : extra
  }

  member_for_owner(id: string, owner: string | null) {
    if (!owner) return null

    if (this.owners.get(id) === owner) return initial_member

    return this.rosters.get(id)?.members.find((m) => m.id === owner) ?? null
  }

  member_owner(id: string, member: string) {
    if (member === 'initial') return this.owner(id)

    return this.member_for_owner(id, member)?.id === member ? member : null
  }

  membership_revision(key: string, id: string) {
    const epoch = this.terms.get(id)?.epoch ?? '-'
    const version = this.rosters.get(id)?.version ?? 0
    return createHmac('sha256', key)
      .update(`members:${id}:${epoch}:${version}:${this.owner(id) ?? ''}`)
      .digest('hex')
  }

  // A new identity for a label, at a roster's version, with the chat it carries on if any.
  private member_minted(label: string, version: number, chat: string | undefined): BoardMember {
    const id = `m-${this.environment.id_create()}-${version}`
    const member = chat === undefined ? { id, label } : { id, label, chat }
    assert(member_valid(member), 'a new member can be recovered')
    assert(member_chat(member) === (chat ?? id), 'a new member is in the chat it was given')
    return member
  }

  // A member added may carry on a chat another agent began, named by that agent's id; the caller
  // has checked the name.
  change_members(
    key: string,
    id: string,
    label: string | null,
    remove?: string,
    proof?: string,
    chat?: string,
  ) {
    if (!this.find(id) || id === board_default_id) return 'unavailable'

    assert(label !== null || remove !== undefined, 'a membership change names an operation')
    assert(chat === undefined || (label !== null && chat !== label), 'a chat is carried by another')
    const current = this.members(id)

    if (
      remove !== undefined &&
      (proof !== this.membership_revision(key, id) || !current.some((m) => m.id === remove))
    )
      return 'membership_changed'

    if (
      label !== null &&
      (!member_label_valid(label) || current.some((m) => m.id !== remove && m.label === label))
    )
      return 'invalid_label'

    const room = this.board(id)

    if (room.kind !== 'board') return 'unavailable'

    if (remove && room.board.native.writing(remove)) return 'member_writing'

    const roster = this.rosters.get(id)
    const version = (roster?.version ?? 0) + 1

    if (!Number.isSafeInteger(version)) return 'members_full'

    const members = (roster?.members ?? []).filter((m) => m.id !== remove)
    const member = label === null ? null : this.member_minted(label, version, chat)

    if (member) {
      if (member.id === this.owner(id)) return 'membership_changed'

      assert(member_valid(member), 'the generated identity and label can be recovered')
      members.push(member)
    }

    assert(!members.some((m) => m.id === remove), 'the removed identity cannot survive')
    assert(version > (roster?.version ?? 0), 'a replaced identity cannot be minted again')
    const rosters = new Map(this.rosters).set(id, { version, members })

    if (roster_size(rosters) > roster_bytes_max) return 'members_full'

    const owners = new Map(this.owners)

    if (remove === 'initial') owners.delete(id)

    this.commit(this.sessions, owners, this.pending, this.allocation, this.terms, rosters)

    if (remove) {
      this.reconcile_needed.add(id)
      this.detach(id, remove)
      this.reconcile(room.board)
    }

    assert(!remove || !this.member_owner(id, remove), 'a revoked term cannot authenticate')
    assert(!member || this.member_owner(id, member.id) === member.id, 'durable new identity')
    return { member }
  }

  private reconcile(board: Board) {
    const { session } = board
    board.events.staffed(this.members(session), (member) => this.listening(session, member))

    if (!this.reconcile_needed.has(board.session)) return

    assert(this.rosters.has(board.session), 'only managed boards need member reconciliation')
    board.events.reconcile(this.members(board.session))
    this.reconcile_needed.delete(board.session)
  }

  // Only a host is issued a credential. Chat on a board needs none.
  credential(key: string, id: string, owner: string): string {
    const member = this.member_for_owner(id, owner)
    assert(member !== null, 'only the current binding issues credentials')

    if (member.id !== 'initial') return scoped_key(key, 'member', id, member.id)

    return scoped_key(key, 'host', id, owner, this.terms.get(id)?.epoch)
  }

  private inspect(key: string, session: string, owner: string) {
    const current = [...this.owners].find(([, candidate]) => candidate === owner)?.[0] ?? null
    const previous = this.owner(session)
    const leave = current === session ? null : current
    const displace = previous === owner ? null : previous
    assert(this.saved !== null, 'inspection requires a durable registry')
    assert(this.find(session) !== null, 'inspect only an explicitly selected existing board')
    const revision = createHmac('sha256', key)
      .update(`inspect:${session}:${owner}:`)
      .update(this.saved)
      .digest('hex')
    return { session, leave, displace, revision }
  }

  inspect_deliveries(key: string, session: string, owner: string) {
    const plan = this.inspect(key, session, owner)

    if (this.rosters.has(session) || (plan.leave && this.rosters.has(plan.leave))) return null

    const digest = createHmac('sha256', key)
    digest.update(`interrupt:${this.incarnation}:${this.registry_writes}:${plan.revision}`)
    const deliveries = []
    const interrupted = []
    const cuts = new Map<string, HandoffCut>()

    for (const id of [session, plan.leave]) {
      if (!id) continue

      // Opening a full room saves its restart clock. Inspect only the bounded event journal.
      if (!this.environment.disk_exists(id)) return null

      let journal = this.boards.get(id)?.events

      if (!journal) {
        try {
          journal = BoardEvents.read(this.environment.disk_board(id), this.terms.get(id)?.cut)
        } catch (error) {
          if (error instanceof StorageError) return null

          throw error
        }
      }

      const { counts, cut, deliveries: exposed } = journal.handoff()

      if (this.owner(session) !== owner) {
        for (const event of exposed) interrupted.push({ session: id, ...event })
      }

      const activity = this.listener_activity.get(id) ?? 0
      digest.update(`:${id}:${activity}:${cut.change}:${cut.digest}`)
      deliveries.push({ session: id, ...counts })

      if (counts.queued + counts.received + counts.working > 0) cuts.set(id, cut)
    }

    const revision = digest.digest('hex')
    const recovery =
      cuts.size > 0 && this.owner(session) !== owner
        ? createHmac('sha256', key).update(`interrupt:${revision}`).digest('hex')
        : null
    assert(deliveries.length === (plan.leave ? 2 : 1), 'every affected board is shown')
    assert(cuts.size <= deliveries.length, 'only inspected boards can be interrupted')
    return { public: { ...plan, revision, deliveries, recovery, interrupted }, cuts }
  }

  // Synchronous with inspection and confirmation in the route. Never open or create another
  // room for the displaced owner. The registry rename is the only assignment commit point.
  attach(
    key: string,
    session: string,
    owner: string,
    confirmed: Confirmation,
    prepare?: (revision: string, token: string) => void,
  ) {
    assert(session !== board_default_id, 'a host never claims the personal board')
    const inspected = this.inspect_deliveries(key, session, owner)

    if (!inspected) return 'damaged'

    const { revision, leave, displace, recovery } = inspected.public

    if (confirmed.revision !== revision) return 'assignment_changed'

    if (confirmed.leave !== leave || confirmed.displace !== displace) {
      return 'confirmation_required'
    }

    assert(leave !== session, 'the destination cannot also be released')

    if (confirmed.interrupt === undefined) return 'confirmation_required'

    if (confirmed.interrupt === null && recovery !== null) return 'in_flight'

    if (confirmed.interrupt !== recovery) return 'assignment_changed'

    if (this.owner(session) === owner) return 'already_bound'

    const cuts = recovery ? inspected.cuts : undefined
    const save = () => prepare?.(revision, scoped_key(key, 'host', session, owner, revision))
    return this.assign(session, owner, revision, leave, cuts, save)
  }

  private assign(
    session: string,
    owner: string,
    revision: string,
    leave: string | null,
    cuts: ReadonlyMap<string, HandoffCut> | undefined,
    prepare: () => void,
  ) {
    assert(this.owner(session) !== owner, 'a new term requires a change of owner')
    assert(!cuts || cuts.size > 0, 'explicit recovery must interrupt at least one delivery')
    const terms = new Map(this.terms)
    const owners = new Map(this.owners)

    for (const id of [session, leave]) {
      if (id === null) continue

      const room = this.board(id)

      if (room.kind !== 'board') return room.kind

      if (!room.board.native.idle()) return 'busy'

      const cut = cuts?.get(id)

      if (cut) {
        if (cut.change > handoff_change_max) return 'damaged'

        const actual = room.board.events.handoff().cut

        if (cut.change !== actual.change || cut.digest !== actual.digest) {
          return 'assignment_changed'
        }
      } else if (room.board.events.outstanding().some((e) => !e.unpolled)) return 'in_flight'

      const prior = terms.get(id)
      const pairing = prior?.pairing ?? this.owner(id) ?? owner
      terms.set(id, { ...prior, pairing, epoch: revision, ...(cut ? { cut } : {}) })
    }

    if (leave !== null) {
      assert(owners.get(leave) === owner, 'release only the confirmed current assignment')
      owners.delete(leave)
    }

    owners.set(session, owner)
    assert(new Set(owners.values()).size === owners.size, 'one board per host')
    prepare()
    this.commit(this.sessions, owners, this.pending, this.allocation, terms)

    this.detach(session)

    if (leave !== null) this.detach(leave)

    assert(this.listeners.size <= board_sessions_count_max, 'remaining streams fit the budget')

    for (const [id, cut] of cuts ?? []) this.boards.get(id)?.events.apply_handoff(cut)

    assert(this.owner(session) === owner, 'a successful attach is durable')
    assert(leave === null || this.owner(leave) === null, 'the previous assignment was released')
    assert(this.terms.get(session)?.epoch === revision, 'new host authority uses the new term')
    return 'attached'
  }

  // An owner has exactly one board. Reopening a binding never allocates a replacement.
  link(owner: string): LinkResult {
    assert(owner_pattern.test(owner), 'a link has a validated owner')

    for (const [id, bound] of this.owners) {
      if (bound !== owner) continue

      const session = this.find(id)
      assert(session !== null, 'a bound board is listed')

      return { kind: 'created', session }
    }

    const result = this.create(null, owner)

    if (result.kind === 'created') assert(this.owner(result.session.id) === owner, 'binding saved')

    return result
  }

  // `project` files the new board at once, in the same write that lists it.
  create(name: string | null, owner?: string, project: string | null = null): CreateResult {
    assert(name === null || board_name_clean(name, board_name_length_max) === name, 'clean name')
    assert(project === null || this.project_find(project) !== null, 'a listed project')

    assert(owner === undefined || owner_pattern.test(owner), 'a linked board has a valid owner')
    assert(owner === undefined || !Array.from(this.owners.values()).includes(owner), 'unique owner')

    if (this.sessions.length === board_sessions_count_max) return { kind: 'full' }

    const next = this.id_unused()

    if (next === null) throw new StorageError('No unused board address could be allocated.')

    const { id, serial } = next
    assert(id !== this.pending, 'a new room never opens on a pending deletion')
    assert(id !== board_default_id, 'allocation never reuses the root directory')

    // Written before the board is listed: a crash in between leaves an unlisted directory,
    // which `id_unused` never hands out again, and never a listed board that is half native.
    Board.initialize_native(this.environment.disk_board(id), this.environment.id_create(), id)

    const session: BoardSession = {
      id,
      name,
      named_by: name === null ? null : 'person',
      created_at_ms: this.environment.time.now_ms(),
    }
    const owners = owner === undefined ? this.owners : new Map(this.owners).set(id, owner)
    this.commit(
      [...this.sessions, session],
      owners,
      this.pending,
      { ...this.allocation, serial },
      this.terms,
      this.rosters,
      project === null ? this.filed : projects_moved(this.filed, id, project),
    )
    assert(this.find(id) === session, 'a created board is listed')
    assert((project_of(this.filed, id)?.id ?? null) === project, 'filed where it was asked')
    assert(this.sessions.length <= board_sessions_count_max, 'sessions are bounded')
    return { kind: 'created', session }
  }

  // A person's rename always applies, whoever named the board before.
  rename(id: string, name: string): RenameResult {
    assert(board_name_clean(name, board_name_length_max) === name, 'a new name is clean')
    const previous = this.find(id)

    if (previous === null) return { kind: 'not_found' }

    const session: BoardSession = { ...previous, name, named_by: 'person' }
    this.commit(this.sessions.map((candidate) => (candidate.id === id ? session : candidate)))
    assert(this.find(id)?.name === name, 'the new name is listed')
    return { kind: 'renamed', session }
  }

  projects(): readonly BoardProject[] {
    assert(this.filed.length <= board_projects_count_max, 'projects are bounded')
    assert(projects_consistent(this.filed, this.ids()), 'every filed board is listed once')
    return this.filed
  }

  project_find(id: string): BoardProject | null {
    assert(id.length > 0, 'an id is not empty')
    return this.filed.find((project) => project.id === id) ?? null
  }

  // Makes a project at the top, or in `parent`, first among the projects there: the newest is
  // where the list of boards names it, as the newest board is first among the boards.
  project_create(name: string, parent: string | null = null): ProjectResult {
    assert(board_name_clean(name, board_name_length_max) === name, 'a project name is clean')
    assert(parent === null || project_id_pattern.test(parent), 'a parent is a project or none')

    if (parent !== null && this.project_find(parent) === null) return { kind: 'not_found' }

    if (parent !== null && project_path(this.filed, parent).length >= project_depth_max) {
      return { kind: 'too_deep' }
    }

    if (this.filed.length === board_projects_count_max) return { kind: 'full' }

    const id = this.project_id_unused()
    const project: BoardProject = {
      id,
      name,
      created_at_ms: this.environment.time.now_ms(),
      ...(parent === null ? {} : { parent }),
      boards: [],
    }
    assert(project.boards.length === 0, 'a new project is empty')
    this.commit_projects([project, ...this.filed])
    assert(this.project_find(id) === project, 'a created project is listed')
    assert(this.filed.length <= board_projects_count_max, 'projects are bounded')
    return { kind: 'project', project }
  }

  project_rename(id: string, name: string): ProjectResult {
    assert(board_name_clean(name, board_name_length_max) === name, 'a project name is clean')
    const previous = this.project_find(id)

    if (previous === null) return { kind: 'not_found' }

    const project: BoardProject = { ...previous, name }
    assert(project.boards === previous.boards, 'a rename files nothing')
    this.project_replace(project)
    assert(this.project_find(id)?.name === name, 'the new name is listed')
    return { kind: 'project', project }
  }

  // The order a person gave the boards in no project. See `boards_loose`.
  loose_order(): readonly string[] {
    assert(arranged_consistent(this.arranged, this.filed, this.ids()), 'only loose boards')
    return this.arranged
  }

  // Lists the boards of one project, or of none when `id` is null, in the order given.
  // `boards` names what the caller saw: a list that has gained or lost a board since is not
  // rearranged on old news.
  board_order(id: string | null, boards: readonly string[]): 'ordered' | 'not_found' | 'stale' {
    assert(boards.every((board) => board_id_pattern.test(board)), 'ordered boards have ids')
    const previous = id === null ? null : this.project_find(id)

    if (id !== null && previous === null) return 'not_found'

    const filed = new Set(this.filed.flatMap((project) => project.boards))
    const loose = this.sessions.map((session) => session.id).filter((board) => !filed.has(board))

    if (!boards_rearranged(previous?.boards ?? loose, boards)) return 'stale'

    if (previous === null) this.commit_projects(this.filed, boards)
    else this.project_replace({ ...previous, boards })

    assert(id === null || this.project_find(id)?.boards === boards, 'the order is recorded')
    assert(id !== null || this.arranged === boards, 'the loose order is recorded')
    return 'ordered'
  }

  // Files a project in `to`, or at the top when `to` is null, with all it holds. `from` is where
  // the caller saw it. A project never goes inside itself, nor deeper than the bound. Given an
  // `index`, it goes at that place among the projects there, counted without it, which also
  // rearranges the projects of one place; without one it keeps its place in the order kept.
  project_move(
    id: string,
    to: string | null,
    from: string | null,
    index?: number,
  ): ProjectMoveResult {
    assert(project_id_pattern.test(id), 'a moved project has a valid id')
    assert(to === null || project_id_pattern.test(to), 'a destination is a project or none')
    assert(index === undefined || (Number.isInteger(index) && index >= 0), 'a place is counted')
    const previous = this.project_find(id)

    if (previous === null || (to !== null && this.project_find(to) === null)) {
      return { kind: 'not_found' }
    }

    if ((previous.parent ?? null) !== from) return { kind: 'stale' }

    if (to !== null && projects_within(this.filed, id).has(to)) return { kind: 'inside' }

    const above = to === null ? 0 : project_path(this.filed, to).length

    if (above + project_height(this.filed, id) > project_depth_max) return { kind: 'too_deep' }

    if (index !== undefined) {
      const there = projects_in(this.filed, to).filter((project) => project.id !== id)

      if (index > there.length) return { kind: 'stale' }

      this.commit_projects(project_placed_at(this.filed, id, to, index))
    } else if (from !== to) {
      this.project_replace(project_placed(previous, to ?? undefined))
    }

    assert((this.project_find(id)?.parent ?? null) === to, 'the project is where it was sent')
    return { kind: 'project', project: this.project_find(id)! }
  }

  // Hands what the project holds, its boards and its projects, to the project it is in, or sets
  // them at the top and loose when it is at the top. No project operation deletes a board.
  // `name` is the name the caller saw: a project renamed since is not the one they meant.
  project_remove(id: string, name: string | null): 'removed' | 'not_found' | 'stale' {
    const previous = this.project_find(id)

    if (previous === null) return 'not_found'

    if (name !== null && previous.name !== name) return 'stale'

    const boards_before = this.sessions.length
    this.commit_projects(projects_removed(this.filed, id))
    assert(this.project_find(id) === null, 'a deleted project is not listed')
    assert(this.sessions.length === boards_before, 'deleting a project deletes no board')
    return 'removed'
  }

  // Files a board in `to`, or in no project when `to` is null. `from` is where the caller saw
  // it: a board that has moved since is not moved again on old news. Given an `index`, it goes
  // at that place among the boards there, counted without it, as a page lists them; without
  // one it goes at the top of a project.
  board_move(session: string, to: string | null, from: string | null, index?: number): MoveResult {
    assert(board_id_pattern.test(session), 'a moved board has a valid id')
    assert(to === null || project_id_pattern.test(to), 'a destination is a project or none')
    assert(from === null || project_id_pattern.test(from), 'an origin is a project or none')
    assert(index === undefined || (Number.isInteger(index) && index >= 0), 'a place is counted')
    if (this.find(session) === null) return { kind: 'not_found' }

    if (to !== null && this.project_find(to) === null) return { kind: 'not_found' }

    // The first board is only ever rearranged among the boards in no project.
    if (session === board_default_id && (to !== null || index === undefined)) {
      return { kind: 'home' }
    }

    const current = project_of(this.filed, session)

    if ((current?.id ?? null) !== from) return { kind: 'stale' }

    if (index !== undefined) {
      const loose = boards_loose(this.filed, this.sessions, this.arranged).map((one) => one.id)
      const there = to === null ? loose : this.project_find(to)!.boards

      if (index > there.filter((board) => board !== session).length) return { kind: 'stale' }

      const placed = board_placed({ projects: this.filed, loose }, session, to, index)
      this.commit_projects(placed.projects, placed.loose)
    } else if (from !== to) {
      this.commit_projects(projects_moved(this.filed, session, to))
    }

    const project = to === null ? null : this.project_find(to)
    assert(project_of(this.filed, session) === project, 'the board is filed where it was sent')
    return { kind: 'moved', project }
  }

  private project_replace(project: BoardProject): void {
    assert(this.project_find(project.id) !== null, 'only a listed project is replaced')
    const count = this.filed.length
    this.commit_projects(this.filed.map((other) => (other.id === project.id ? project : other)))
    assert(this.filed.length === count, 'replacing a project adds and removes none')
  }

  private project_id_unused(): string {
    for (let attempt = 0; attempt < board_projects_count_max + 1; attempt += 1) {
      const id = this.environment.id_create()
      assert(project_id_pattern.test(id), 'a generated id is sixteen hex digits')

      if (this.project_find(id) === null) return id
    }

    throw new StorageError('No unused project id could be made.')
  }

  private ids(): Set<string> {
    const ids = new Set(this.sessions.map((session) => session.id))
    assert(ids.size === this.sessions.length, 'every listed board is distinct')
    return ids
  }

  private commit_projects(projects: readonly BoardProject[], arranged = this.arranged): void {
    assert(projects.length <= board_projects_count_max, 'projects are bounded')
    assert(projects_consistent(projects, this.ids()), 'every filed board is listed once')
    this.commit(
      this.sessions,
      this.owners,
      this.pending,
      this.allocation,
      this.terms,
      this.rosters,
      projects,
      arranged,
    )
  }

  remove(id: string): 'removed' | 'not_found' | 'busy' {

    // Retry the previous cleanup before recording another. One durable slot bounds recovery.
    const retry = this.pending === id

    if (!retry && this.find(id) === null) return 'not_found'

    if (this.boards.get(id)?.native.idle() === false) return 'busy'

    this.cleanup()

    if (retry) return 'removed'

    const removed = this.members(id)
    const owners = new Map(this.owners)
    owners.delete(id)
    this.commit(
      this.sessions.filter((session) => session.id !== id),
      owners,
      id,
    )
    const board = this.boards.get(id)

    for (const member of removed) this.detach(id, member.id)

    this.reconcile_needed.delete(id)
    this.listener_activity.delete(id)
    this.boards.delete(id)
    this.used_ms.delete(id)
    this.summaries.delete(id)
    this.follow.prune(id)
    this.todos.prune_board(id)
    assert(board === undefined || board.native.idle(), 'no native writer can outlive deletion')
    board?.destroy()
    this.cleanup()
    assert(this.find(id) === null, 'a deleted board cannot reopen')
    assert(this.owner(id) === null, 'a deleted link no longer authorizes anything')
    return 'removed'
  }

  private cleanup(): void {
    if (this.pending === null) return

    assert(this.find(this.pending) === null, 'cleanup only touches a retired board')
    assert(!this.owners.has(this.pending), 'cleanup cannot affect a live binding')
    assert(!this.boards.has(this.pending), 'no socket or timer can write during cleanup')
    this.environment.disk_remove(this.pending)
    this.commit(this.sessions, this.owners, null)
  }

  // The open board for this id, opening it if it is listed and there is room.
  board(id: string): BoardLookup {
    assert(id.length > 0, 'an id is not empty')
    const open = this.boards.get(id)

    if (open !== undefined) {
      this.boards.delete(id)
      this.boards.set(id, open)
      this.used_ms.set(id, this.now_ms())
      assert(open.session === id, 'a cached lookup cannot cross a board boundary')
      this.reconcile(open)
      return { kind: 'board', board: open }
    }

    if (this.find(id) === null) return { kind: 'not_found' }

    assert(this.boards.size < this.sessions.length, 'a listed board not yet open has a place')
    let board: Board

    try {
      if (!this.environment.disk_exists(id)) throw new StorageError(`Missing board ${id}.`)

      const disk = this.environment.disk_board(id)
      const cut = this.terms.get(id)?.cut
      board = Board.open({ time: this.environment.time, disk, session: id }, cut)
    } catch (error) {
      if (!(error instanceof StorageError)) throw error

      return { kind: 'damaged', message: error.message }
    }

    this.boards.set(id, board)
    this.used_ms.set(id, this.now_ms())
    this.summaries.delete(id)

    if (this.rosters.has(id)) this.reconcile_needed.add(id)

    this.reconcile(board)
    assert(board.session === id, 'the opened board is the one asked for')
    assert(this.boards.size <= this.sessions.length, 'every open board is a listed one')
    return { kind: 'board', board }
  }

  // What Home shows of a board: read from it while it is open, and as it was when it closed
  // after. Null for one not read since the start, which `summary_read` reads.
  summary(id: string): BoardSummary | null {
    const session = this.find(id)
    assert(session !== null, 'only a listed board is summed up')
    const board = this.boards.get(id)

    if (board === undefined) return this.summaries.get(id) ?? null

    assert(!this.summaries.has(id), 'an open board is read, never remembered')
    return board_summary(board, session, this.members(id), this.now_ms())
  }

  // Reads a closed board for Home: opens it, keeps what Home shows of it, and closes it again
  // at once, so that Home keeps no board open. One that something began to use stays open.
  summary_read(id: string): BoardSummary | null {
    assert(!this.boards.has(id), 'only a closed board is read to be closed again')
    const lookup = this.board(id)

    if (lookup.kind !== 'board') return null

    const summary = this.summary(id)
    assert(summary !== null, 'an open board is summed up')

    if (this.board_unused(id, lookup.board)) this.board_close(id, lookup.board)

    return summary
  }

  // Closes each board nobody has used for `board_idle_close_ms`, saved as an orderly stop saves
  // it, with what Home shows of it kept. A board in use stays open: a page or a stage connected,
  // a picture or a render waited for, an edit being written, or an agent listening, which reads
  // it as it works. The first board stays open: it is read from the data directory itself.
  // Returns why any board that should have closed could not, which stays open to be tried again.
  boards_close_idle(): string[] {
    const now_ms = this.now_ms()
    const failures: string[] = []

    for (const [id, board] of [...this.boards]) {
      if (id === board_default_id) continue

      if (!this.board_unused(id, board)) this.used_ms.set(id, now_ms)

      const used_ms = this.used_ms.get(id)
      assert(used_ms !== undefined && used_ms <= now_ms, 'an open board was used at a time')

      if (now_ms - used_ms < board_idle_close_ms) continue

      try {
        this.board_close(id, board)
      } catch (error) {
        if (error instanceof AssertionError) throw error

        this.used_ms.set(id, now_ms)
        failures.push(`Board ${id} stays open: ${String(error)}`)
      }
    }

    assert(failures.length <= this.boards.size, 'a board that failed to close is open')
    assert(this.boards.size + this.summaries.size <= this.sessions.length, 'each board once')
    return failures
  }

  // Whether nothing uses an open board: no page, stage, waiter or writer, and no agent listening.
  private board_unused(id: string, board: Board): boolean {
    assert(this.boards.get(id) === board, 'only an open board is asked whether it is used')
    const prefix = `${id}:`
    const listened = [...this.listeners.keys()].some((lane) => lane.startsWith(prefix))
    assert(this.listeners.size <= board_sessions_count_max, 'listeners are bounded')
    return id !== board_default_id && board.idle() && !listened
  }

  // Saves a board and lets it go, keeping what Home shows of it. A save that fails throws
  // before anything is let go: the board is then still open, and whole.
  private board_close(id: string, board: Board): void {
    assert(this.board_unused(id, board), 'only a board nothing uses is closed')
    const session = this.find(id)
    assert(session !== null, 'an open board is listed')
    const summary = board_summary(board, session, this.members(id), this.now_ms())
    board.close()
    this.boards.delete(id)
    this.used_ms.delete(id)
    this.summaries.set(id, summary)
    assert(this.board_open(id) === null, 'a closed board is out of memory')
  }

  // Only a board already in memory: a message for a closed board has nowhere to go. Nothing that
  // sends one is there: a board with a page, a stage or a render waited for is never closed.
  board_open(id: string): Board | null {
    assert(id.length > 0, 'an id is not empty')
    const board = this.boards.get(id) ?? null
    assert(board === null || board.session === id, 'an open board is filed under its own id')
    return board
  }

  open_count(): number {
    assert(this.boards.size <= board_sessions_count_max, 'open boards are bounded')
    assert(this.boards.size <= this.sessions.length, 'only listed rooms are open')
    return this.boards.size
  }

  // The terms the hosts of boards hold now, each by the revision it was attached at, which names
  // its private binding (server_run.ts). Any other binding is of a host that has left its board,
  // given it up to another host, or lost it with the board.
  bindings_live(): Set<string> {
    const live = new Set<string>()

    for (const id of this.owners.keys()) {
      const epoch = this.terms.get(id)?.epoch

      if (epoch !== undefined) live.add(epoch)
    }

    assert(live.size <= this.owners.size, 'a binding is held by a host of a board')
    assert([...live].every((epoch) => credential_pattern.test(epoch)), 'a binding names a term')
    return live
  }

  // An orderly stop: every open board is saved.
  close(): void {
    assert(this.boards.size <= this.sessions.length, 'only listed rooms need closing')

    for (const board of this.boards.values()) board.close()

    this.boards.clear()
    this.used_ms.clear()
    this.summaries.clear()
    assert(this.boards.size === 0, 'every board was closed')
  }

  destroy(): void {
    for (const board of this.boards.values()) board.destroy()

    this.boards.clear()
    this.used_ms.clear()
    this.summaries.clear()
    assert(this.boards.size === 0, 'every board was destroyed')
  }

  private id_unused(): { id: string; serial: number } | null {

    // Even a repeated random value after restart cannot revive a bookmark or credential.
    // Pre-upgrade random ids (at most one registry full) remain reserved independently.
    for (let step = 1; step <= board_sessions_count_max; step += 1) {
      const serial = this.allocation.serial + step

      if (serial > allocation_max) break

      const prefix = this.environment.id_create().slice(0, 10)
      const id = prefix + serial.toString(16).padStart(6, '0')
      assert(board_id_pattern.test(id), 'a generated id is sixteen hex digits')

      if (this.allocation.legacy.includes(id) || this.environment.disk_exists(id)) continue

      assert(this.find(id) === null, 'a new allocation has never been listed')
      return { id, serial }
    }

    return null
  }

  // Write first, then swap. Only a provably uncommitted write is recoverable in-process.
  private commit(
    sessions: readonly BoardSession[],
    owners = this.owners,
    pending = this.pending,
    allocation = this.allocation,
    terms = this.terms,
    rosters = this.rosters,
    projects = this.filed,
    arranged = this.arranged,
  ): void {
    assert(sessions.length <= board_sessions_count_max, 'sessions are bounded')
    const ids = new Set(sessions.map((session) => session.id))
    projects = projects_listed(projects, ids)
    arranged = arranged_loose(arranged, projects, ids)
    assert(ids.size === sessions.length, 'a room must not have two registry entries')
    assert([...owners.keys()].every((id) => ids.has(id)), 'all credentials name listed rooms')
    assert(!owners.has(board_default_id), 'private links never claim the personal board')
    assert(sessions.findIndex((s) => s.id === board_default_id) <= 0, 'the home room stays first')
    assert(allocation.serial >= this.allocation.serial, 'issued board identities never roll back')

    if (pending !== null) {
      assert(!owners.has(pending), 'a retired board has no owner')
      assert(!sessions.some((board) => board.id === pending), 'a retired board is not listed')
    }

    terms = without_deleted(terms, pending)
    rosters = without_deleted(rosters, pending)

    assert([...rosters.keys()].every((id) => ids.has(id)), 'membership cannot outlive a board')
    assert(!rosters.has(board_default_id), 'the personal board has no member authority')
    const next = registry_encode({
      rosters,
      terms,
      sessions,
      owners,
      allocation,
      pending,
      generation: this.generation,
      projects,
      arranged,
    })

    try {
      this.environment.disk.write_atomic(file_name, next)
    } catch (error) {
      if (error instanceof AssertionError) throw error

      // An I/O failure after rename is ambiguous. Never let a later commit overwrite a
      // deletion using pre-deletion memory. Restart from the actual durable state instead.
      assert(this.saved_matches(this.saved), 'failed registry commit left the old file intact')
      throw error
    }

    assert(this.saved_matches(next), 'the complete new registry is durable before it is served')

    // A rename and its reversal may restore identical bytes. Recovery still needs a fresh look.
    this.registry_writes++
    assert(Number.isSafeInteger(this.registry_writes), 'the recovery inspection fence never wraps')
    this.rosters = rosters
    this.terms = terms
    this.filed = projects
    this.arranged = arranged
    this.saved = next
    this.sessions = sessions
    this.owners = owners
    this.allocation = allocation
    this.pending = pending
  }

  private saved_matches(expected: Uint8Array | null): boolean {
    try {
      const actual = this.environment.disk.read(file_name)

      if (actual === null || expected === null) return actual === expected

      return Buffer.compare(actual, expected) === 0
    } catch (error) {
      if (error instanceof AssertionError) throw error

      return false
    }
  }
}

// A fenced registry requires its root marker on every subsequent start.
export type RegistryState = {
  readonly rosters?: Rosters
  readonly terms?: Terms
  readonly generation?: string | null
  readonly sessions: readonly BoardSession[]
  readonly owners: ReadonlyMap<string, string>
  readonly allocation: Allocation
  readonly pending: string | null
  readonly projects?: readonly BoardProject[]

  // The boards in no project, in the order a person gave them.
  readonly arranged?: readonly string[]
}

// The projects with `session` filed at the top of `to`, or in none.
function projects_moved(
  projects: readonly BoardProject[],
  session: string,
  to: string | null,
): BoardProject[] {
  assert(board_id_pattern.test(session), 'a moved board has a valid id')
  assert(session !== board_default_id, 'the first board is never filed')
  assert(to === null || projects.some((project) => project.id === to), 'a listed destination')
  return projects.map((project) => {
    const boards = project.boards.filter((board) => board !== session)
    return { ...project, boards: project.id === to ? [session, ...boards] : boards }
  })
}

// The loose order without the boards it can no longer name: one deleted, or filed since.
function arranged_loose(
  arranged: readonly string[],
  projects: readonly BoardProject[],
  ids: ReadonlySet<string>,
): readonly string[] {
  const filed = new Set(projects.flatMap((project) => project.boards))
  const loose = arranged.every((id) => ids.has(id) && !filed.has(id))
    ? arranged
    : arranged.filter((id) => ids.has(id) && !filed.has(id))
  assert(loose.length <= arranged.length, 'pruning an order adds no board')
  assert(arranged_consistent(loose, projects, ids), 'the order names loose boards only')
  return loose
}

// The projects without the boards that are no longer listed: a deleted board leaves its
// project in the same write that unlists it.
function projects_listed(
  projects: readonly BoardProject[],
  ids: ReadonlySet<string>,
): readonly BoardProject[] {
  const listed = projects.every((project) => project.boards.every((board) => ids.has(board)))
    ? projects
    : projects.map((project) => ({
        ...project,
        boards: project.boards.filter((board) => ids.has(board)),
      }))
  assert(listed.length === projects.length, 'unlisting a board removes no project')
  assert(projects_consistent(listed, ids), 'every filed board is listed once')
  return listed
}

export function registry_encode(state: RegistryState): Uint8Array {
  assert(state.sessions.length <= board_sessions_count_max, 'sessions are bounded')
  assert(state.owners.size <= state.sessions.length, 'only listed boards can be owned')
  const format = state.generation ? native_format : registry_format
  const interrupted = [...(state.terms?.values() ?? [])].some((term) => term.cut)
  const base = state.rosters?.size
    ? members_format
    : interrupted
      ? interrupted_format
      : state.terms?.size
        ? attached_format
        : format
  const projects = state.projects ?? []
  const arranged = state.arranged ?? []
  assert(projects.length <= board_projects_count_max, 'projects are bounded')
  assert(arranged.length <= state.sessions.length, 'an order names listed boards')
  const nested = projects.some((project) => project.parent !== undefined)
  const filing =
    projects.length + arranged.length === 0
      ? { format: base }
      : {
          format: nested ? nested_format : projects_format,
          base,
          projects,
          ...(arranged.length > 0 ? { arranged } : {}),
        }
  const json = {
    ...(state.rosters?.size ? { rosters: Object.fromEntries(state.rosters) } : {}),
    ...filing,
    ...(state.terms?.size ? { terms: Object.fromEntries(state.terms) } : {}),
    ...(state.generation ? { generation: state.generation } : {}),
    sessions: state.sessions,
    owners: Object.fromEntries(state.owners),
    allocation: state.allocation,
    pending: state.pending,
  }
  const payload = new TextEncoder().encode(JSON.stringify(json))
  return envelope_encode({ kind: 'registry', label, payload })
}

function session_default(): BoardSession {
  const session = { id: board_default_id, name: null, named_by: null, created_at_ms: 0 }
  assert(board_id_pattern.test(session.id), 'the default id is well formed')
  assert(session.name === null, 'the default board starts unnamed, as before sessions')
  return session
}

// The registry file is untrusted like any input. Damage stops the server, because starting
// without it would hide every board but the default one.
export function registry_read(bytes: Uint8Array): RegistryState {
  const decoded = envelope_decode(bytes, 'registry')

  if (!decoded.ok) throw new StorageError(`${file_name} is damaged: ${decoded.reason}`)

  let parsed: unknown

  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
  } catch {
    throw new StorageError(`${file_name} is damaged: it is not JSON`)
  }

  const { json, filed, kept, nested } = format_read(parsed as Record<string, unknown> | null)
  const known =
    json?.format === members_format ||
    json?.format === interrupted_format ||
    json?.format === attached_format ||
    json?.format === native_format ||
    json?.format === registry_format ||
    json?.format === permanent_home_format ||
    json?.format === legacy_format
  const list = known ? json.sessions : null

  if (!Array.isArray(list) || list.length > board_sessions_count_max) {
    throw new StorageError(`${file_name} is damaged: unknown format or session count`)
  }

  const sessions = list.map(session_read)
  const ids = new Set(sessions.map((session) => session.id))

  const interrupted = json?.format === interrupted_format
  const managed = json?.format === members_format
  const attached = managed || interrupted || json?.format === attached_format
  const native = json?.format === native_format || (attached && 'generation' in json!)
  const generation = generation_valid(json?.generation) ? json.generation : null

  if (native !== (generation !== null)) throw new StorageError('Invalid native registry.')

  const modern = attached || native || json?.format === registry_format
  const needs_original = !modern || ids.has(board_default_id)

  if (ids.size !== sessions.length || (needs_original && sessions[0]?.id !== board_default_id)) {
    throw new StorageError(`${file_name} is damaged: inconsistent board identities`)
  }

  assert(sessions.length <= board_sessions_count_max, 'a read registry is bounded')
  assert(ids.size === sessions.length, 'every listed board is distinct')
  assert(
    sessions.every((session) => board_id_pattern.test(session.id)),
    'read ids are valid',
  )
  const owners = owners_read(json?.owners, ids)
  const { pending, allocation } = lifecycle_read(json!, ids)
  const terms = terms_read(json!.terms, ids, attached, interrupted, managed)

  if (!managed && json!.rosters !== undefined) throw new StorageError('Unexpected membership data.')

  const rosters = managed ? rosters_read(json!.rosters, ids, owners) : undefined
  const filing = filed ? filing_read(json!, sessions, kept, nested) : {}
  return { sessions, owners, pending, allocation, generation, terms, rosters, ...filing }
}

// Under the projects format, the rest of the file is read as the format `base` names. The
// older formats never carried projects: finding them there is damage, not data.
function format_read(outer: Record<string, unknown> | null) {
  const kept = outer?.format === kept_format
  const nested = outer?.format === nested_format
  const filed = kept || nested || outer?.format === projects_format
  const stray = outer?.projects !== undefined || outer?.base !== undefined

  if ((!filed && (stray || outer?.arranged !== undefined)) || (kept && 'arranged' in outer!)) {
    throw new StorageError(`${file_name} is damaged: unexpected project data`)
  }

  assert(!filed || outer !== null, 'a filed registry is an object')
  return { json: filed ? { ...outer, format: outer.base } : outer, filed, kept, nested }
}

// The projects and the loose order of a filed registry. One with neither is not filed.
function filing_read(
  json: Record<string, unknown>,
  sessions: readonly BoardSession[],
  kept: boolean,
  nested: boolean,
): { projects: BoardProject[]; arranged: string[] } {
  const { projects: input, arranged = [] } = json
  const ids = new Set(sessions.map((session) => session.id))

  if (!Array.isArray(input) || input.length > board_projects_count_max) {
    throw new StorageError(`${file_name} is damaged: unknown project count`)
  }

  const projects = input.map((value) => project_read(value, sessions, kept, nested))
  const ordered =
    Array.isArray(arranged) && arranged.every((id): id is string => typeof id === 'string')

  if (!projects_consistent(projects, ids) || projects.length + [arranged].flat().length === 0) {
    throw new StorageError(`${file_name} is damaged: inconsistent projects`)
  }

  if (!ordered || !arranged_consistent(arranged, projects, ids)) {
    throw new StorageError(`${file_name} is damaged: inconsistent board order`)
  }

  assert(projects.length <= board_projects_count_max, 'read projects are bounded')
  assert(arranged.length <= sessions.length, 'a read order names listed boards')
  return { projects, arranged }
}

// A project from the first format lists its boards as that format showed them: the kept one,
// then newest first.
// Only the nested format names a project's parent.
function project_read(
  value: unknown,
  sessions: readonly BoardSession[],
  old: boolean,
  nested: boolean,
): BoardProject {
  const json = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const { id, name, created_at_ms, boards, parent } = json
  const kept = old ? json.kept : null
  const placed = nested && 'parent' in json
  const keys = (old ? 5 : 4) + (placed ? 1 : 0)
  const valid =
    typeof id === 'string' &&
    project_id_pattern.test(id) &&
    board_name_clean(name, board_name_length_max) === name &&
    typeof created_at_ms === 'number' &&
    Number.isFinite(created_at_ms) &&
    created_at_ms >= 0 &&
    Array.isArray(boards) &&
    boards.length <= board_sessions_count_max &&
    boards.every((board) => typeof board === 'string' && board_id_pattern.test(board)) &&
    (kept === null || (typeof kept === 'string' && boards.includes(kept))) &&
    (!placed || (typeof parent === 'string' && project_id_pattern.test(parent))) &&
    Object.keys(json).length === keys

  if (!valid) throw new StorageError(`${file_name} is damaged: a project is malformed`)

  assert(typeof id === 'string' && typeof name === 'string', 'a valid project is named')
  assert(Array.isArray(boards), 'a valid project lists its boards')
  const listed: string[] = old ? boards_as_kept(boards, kept as string | null, sessions) : boards
  assert(listed.length === boards.length, 'a read project keeps every board')
  const at = placed ? { parent: parent as string } : {}
  return { id, name, created_at_ms: created_at_ms as number, ...at, boards: listed }
}

// A project's boards as the first format showed them: the kept one, then newest first.
function boards_as_kept(
  boards: readonly string[],
  kept: string | null,
  sessions: readonly BoardSession[],
): string[] {
  assert(kept === null || boards.includes(kept), 'a project kept one of its own boards')
  const shown = sessions.map((session) => session.id).reverse()
  const rest = shown.filter((id) => id !== kept && boards.includes(id))
  const listed = kept === null ? rest : [kept, ...rest]
  assert(listed.length <= boards.length, 'only its own boards are listed')
  assert(new Set(listed).size === listed.length, 'each board is listed once')
  return listed
}

function terms_read(
  input: unknown,
  ids: Set<string>,
  attached: boolean,
  interrupted: boolean,
  managed: boolean,
): Terms {
  if ((!attached || managed) && input === undefined) return new Map()

  if (!attached || !input || typeof input !== 'object' || Array.isArray(input)) {
    throw new StorageError('Invalid board assignment history.')
  }

  const terms = new Map<string, Term>()

  for (const [id, value] of Object.entries(input)) {
    if (
      !ids.has(id) ||
      id === board_default_id ||
      typeof value?.pairing !== 'string' ||
      !owner_pattern.test(value.pairing) ||
      typeof value.epoch !== 'string' ||
      !credential_pattern.test(value.epoch)
    )
      throw new StorageError('Invalid board assignment.')

    const cut = value.cut

    if (
      cut !== undefined &&
      ((!interrupted && !managed) ||
        !cut ||
        !Number.isSafeInteger(cut.change) ||
        cut.change < 0 ||
        cut.change > handoff_change_max ||
        typeof cut.digest !== 'string' ||
        !credential_pattern.test(cut.digest))
    )
      throw new StorageError('Invalid event handoff.')

    terms.set(id, {
      pairing: value.pairing,
      epoch: value.epoch,
      ...(cut ? { cut: { change: cut.change, digest: cut.digest } } : {}),
    })
  }

  if (interrupted && ![...terms.values()].some((term) => term.cut)) {
    throw new StorageError('Missing handoff in the interrupted assignment history.')
  }

  assert(terms.size <= ids.size, 'assignment history is bounded by listed boards')
  return terms
}

function owners_read(input: unknown = {}, ids: Set<string>): Map<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new StorageError('Invalid whiteboard links.')
  }

  const owners = new Map<string, string>()
  const used = new Set<string>()

  for (const [id, owner] of Object.entries(input)) {
    if (
      !ids.has(id) ||
      id === board_default_id ||
      typeof owner !== 'string' ||
      !owner_pattern.test(owner) ||
      used.has(owner)
    ) {
      throw new StorageError('Invalid board owner.')
    }

    owners.set(id, owner)
    used.add(owner)
  }

  assert(owners.size <= ids.size, 'only listed boards have owners')
  assert(used.size === owners.size, 'each owner links to one board')
  return owners
}

function lifecycle_read(json: Record<string, unknown>, ids: Set<string>) {

  // v1 files predate deletion; their ids are the whole legacy set at migration.
  if (json.format === legacy_format) {
    const legacy = [...ids].filter((id) => id !== board_default_id)
    return { allocation: { serial: 0, legacy }, pending: null }
  }

  const pending = json.pending
  const valid_id = (id: unknown): id is string =>
    typeof id === 'string' && id !== board_default_id && board_id_pattern.test(id)

  const removable = [
    members_format,
    interrupted_format,
    attached_format,
    registry_format,
    native_format,
  ]
  const retiring_original = removable.includes(String(json.format)) && pending === board_default_id

  if (pending !== null && ((!valid_id(pending) && !retiring_original) || ids.has(pending))) {
    throw new StorageError('Invalid pending board cleanup.')
  }

  const { serial, legacy } = (json.allocation ?? {}) as Partial<Allocation>

  if (
    typeof serial !== 'number' ||
    !Number.isInteger(serial) ||
    serial < 0 ||
    serial > allocation_max ||
    !Array.isArray(legacy) ||
    legacy.length >= board_sessions_count_max ||
    !legacy.every(valid_id)
  ) {
    throw new StorageError('Invalid board allocation history.')
  }

  for (const id of [...ids, pending]) {
    if (!id || id === board_default_id || legacy.includes(id)) continue

    const issued = parseInt(id.slice(-6), 16)

    if (issued < 1 || issued > serial) throw new StorageError('Unissued board id.')
  }

  assert(legacy.length < board_sessions_count_max, 'allocation history is bounded')
  assert(typeof pending !== 'string' || !ids.has(pending), 'a board being removed is not listed')
  return { allocation: { serial, legacy }, pending }
}

function session_read(value: unknown): BoardSession {
  const json = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const { id, name, named_by, created_at_ms } = json
  const name_valid =
    name === null
      ? named_by === null
      : board_name_clean(name, board_name_length_max) === name &&
        board_namers.some((namer) => namer === named_by)
  const valid =
    typeof id === 'string' &&
    board_id_pattern.test(id) &&
    name_valid &&
    typeof created_at_ms === 'number' &&
    Number.isFinite(created_at_ms) &&
    created_at_ms >= 0 &&
    Object.keys(json).length === 4

  if (!valid) throw new StorageError(`${file_name} is damaged: a session is malformed`)

  assert(typeof id === 'string', 'a valid session has an id')
  assert(name === null || typeof name === 'string', 'a valid session has a name or none')
  return {
    id,
    name: name as string | null,
    named_by: named_by as BoardSession['named_by'],
    created_at_ms: created_at_ms as number,
  }
}
