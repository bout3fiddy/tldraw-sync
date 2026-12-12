// One native sync room and its durable edit journal, chat and latest rendered PNG.
import type { BoardMember } from '../shared/board_member'
import {
  InMemorySyncStorage,
  TLSocketRoom,
  type RoomSnapshot,
  type TLRecordAuthorizers,
  type TLSyncStorageTransactionCallback,
  type TLSyncStorageTransactionOptions,
  type TLSyncStorageTransactionResult,
  type WebSocketMinimal,
} from '@tldraw/sync-core'
import {
  createTLSchema,
  DocumentRecordType,
  PageRecordType,
  TLDOCUMENT_ID,
  type TLPage,
  type TLRecord,
} from '@tldraw/tlschema'
import { assert } from '../shared/assert'
import { board_default_id, board_id_pattern } from '../shared/board_session'
import { selection_read } from '../shared/chat_selection'
import type { SketchBounds } from '../shared/canvas_types'
import {
  document_hash_pattern,
  fetch_wait_ms_max,
  fetch_waiters_count_max,
  image_bounds_units_max,
  image_size_bytes_max,
  restart_clock_jump,
  save_delay_ms,
  save_delay_ms_max,
  sessions_count_max,
  sync_message_size_bytes_max,
  type Role,
} from '../shared/constants'
import { document_hash, shapes_count, type DocumentRecord } from '../shared/document_hash'
import type { Time, TimerHandle } from '../shared/time'
import {
  text_code_points_max, type BoardEvent, type EventRequest, type EventState,
} from '../shared/whiteboard'
import { takes_named } from '../shared/take'
import {
  picture_asset,
  picture_asset_proper,
  picture_hash_of,
  picture_shape_problem,
  pictures_page_max,
  type Picture,
} from '../shared/board_picture'
import {
  canvas_video_asset,
  canvas_video_asset_id,
  canvas_video_asset_proper,
  canvas_video_playable,
  mp4_picture_size,
  type CanvasVideo,
} from '../shared/canvas_video'
import { video_hash_pattern, type VideoKept } from '../shared/chat_video'
import { BoardEvents, type HandoffCut } from './board_events'
import { BoardMultiplayer } from './board_multiplayer'
import { BoardTakes } from './board_takes'
import {
  guest_shapes_max,
  shape_as_guest,
  shape_guest_stamp,
  shape_is_guest,
  type GuestStamp,
} from '../shared/multiplayer'
import { VoiceEarly } from './voice_early'
import {
  asset_stays,
  BoardPictures,
  pictures_named,
  pictures_on_page,
  sha256,
  type PicturePut,
} from './board_pictures'
import { BoardVideos, video_asset_stays, videos_shown_named } from './board_videos'
import { BoardRenders, type RenderResult } from './board_renders'
import type { RenderAnswer, RenderAsk } from '../shared/board_render'
import { journal_read, journal_records, NativeScene } from './native_scene'
import { room_view_create } from './native_room_view'
import { page_name_clean } from '../shared/page_name'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'
import '../shared/card_geo' // the card is a geo value every schema here reads

export { StorageError } from './storage'
export type BoardEnvironment = {
  readonly time: Time
  readonly disk: Disk
  readonly session?: string
}
export type ImageResult =
  | { kind: 'image'; bytes: Uint8Array; document_hash: string }
  | { kind: 'empty' }
  | { kind: 'stale'; reason: 'stage_absent' | 'stage_slow' | 'busy' }
type Session = { role: Role; socket: WebSocketMinimal; guest: GuestStamp | null }
type SyncMeta = { readonly guest: GuestStamp | null }
type Image = { document_hash: string; bytes: Uint8Array }
type DocumentState = { clock: number; hash: string; shapes_count: number }
type Waiter = { resolve: (result: ImageResult) => void; timer: TimerHandle }
const schema = createTLSchema()

export class Board {
  private readonly sessions = new Map<string, Session>()
  private readonly waiters: Waiter[] = []
  private document_state_cached: DocumentState | null = null
  private save_timer: TimerHandle | null = null
  private save_deadline_ms: number | null = null
  private clock_saved: number
  private closed = false
  private readonly room: TLSocketRoom<TLRecord, SyncMeta>
  readonly session: string
  readonly native: NativeScene
  readonly multiplayer = new BoardMultiplayer()

  // Talk while sketching: what was said beside what was drawn (`board_takes.ts`).
  readonly takes: BoardTakes

  // A voice message's sound as it is recorded, for an ear to hear early (`voice_early.ts`).
  readonly early: VoiceEarly

  // The videos sent ahead of the messages that name them (`board_videos.ts`).
  readonly videos: BoardVideos

  // The pictures hosts are waiting for a stage to render (`board_renders.ts`).
  private readonly renders: BoardRenders

  private constructor(
    private readonly environment: BoardEnvironment,
    snapshot: RoomSnapshot,
    private image: Image | null,
    readonly events: BoardEvents,
    journal: NonNullable<ReturnType<typeof journal_read>>,
    private readonly pictures: BoardPictures,
  ) {
    // A room saved by an earlier version of the canvas library is brought up to this one as
    // it opens: its records change then, once, and are saved below before anyone connects.
    let opened = false
    const storage = new SavedStorage(snapshot, () => opened && this.save_schedule())
    const clock_read = storage.getClock()

    // A drawing holds what was drawn. A page that would add a record of who is drawing, as
    // the canvas library does where people are named, has that record left out.
    //
    // A page may put a picture on the canvas only as the board's own record of a file the
    // board keeps, and may put nothing that shows bytes or pages from anywhere else. What it
    // offers otherwise is left out, and the page takes the board's word for it.
    const kept = (hash: string) => this.picture_kept(hash)
    const shown = (hash: string) => this.video_shown(hash) !== null
    const guest_count = () => this.shapes().filter(shape_is_guest).length
    const authorizeRecord: TLRecordAuthorizers<TLRecord, SyncMeta> = {
      user: () => null,
      document: ({ session, next, prev }) => (session.meta.guest !== null ? null : next ?? prev),
      page: ({ session, next, prev }) => (session.meta.guest !== null ? null : next ?? prev),
      asset: ({ session, next, prev }) => {
        if (session.meta.guest !== null) return null
        return next === null ? prev : this.asset_own(next) ? next : null
      },
      binding: ({ session, next, prev }) => {
        if (session.meta.guest === null) return next ?? prev
        const target = next ?? prev
        const from = this.room.getRecord(target.fromId)
        return shape_guest_stamp(from)?.id === session.meta.guest.id ? target : null
      },
      shape: (args) => shape_authorize(args, kept, shown, guest_count),
    }
    this.room = new TLSocketRoom<TLRecord, SyncMeta>({ schema, storage, authorizeRecord })
    opened = true
    this.clock_saved = this.room.getCurrentDocumentClock()
    this.session = environment.session ?? board_default_id
    this.takes = new BoardTakes(environment.disk, environment.time)
    this.early = new VoiceEarly(() => environment.time.now_ms())
    const named = () => new Set([...events.videos_open(), ...this.videos_on_canvas()])
    this.videos = new BoardVideos(environment.disk, environment.time, named)
    events.videos_shown_by(() => this.videos_on_canvas())
    this.renders = new BoardRenders(environment.time)
    assert(board_id_pattern.test(this.session), 'the board session is well formed')
    const records = snapshot.documents.map((document) => document.state)
    const upgraded = this.clock_saved !== clock_read
    assert(this.clock_saved >= clock_read, 'opening never rewinds the room')
    assert(
      upgraded || this.document_state().hash === document_hash(records),
      'room matches the disk',
    )

    // Persist the restart clock before admitting a socket, even after consecutive crashes.
    this.save()
    this.native = NativeScene.open(environment.disk, this.room, () => this.save(), journal)
    assert(this.clock_saved === this.room.getCurrentDocumentClock(), 'recovery saved the room')
  }

  static verify_native(disk: Disk, activating: boolean): void {
    const { journal } = room_read(disk)

    if (activating && journal.pending !== null) {
      throw new StorageError('Settle pending edits before activation.')
    }
  }

  static initialize_native(disk: Disk, room_epoch: string, id_namespace: string): void {
    assert(disk.read('board.snapshot') === null, 'only a new room is initialized')
    assert(disk.read('native.journal') === null, 'never replace an existing native identity')
    const records = [
      DocumentRecordType.create({ id: TLDOCUMENT_ID }),
      PageRecordType.create({
        id: PageRecordType.createId('page'),
        name: 'Page 1',
        index: 'a1' as TLPage['index'],
      }),
    ]
    const snapshot = {
      clock: 0,
      schema: schema.serialize(),
      documents: records.map((state) => ({ state, lastChangedClock: 0 })),
    }
    assert(shapes_count(records) === 0, 'new rooms contain no ink')
    snapshot_save(disk, snapshot)
    NativeScene.create_file(disk, { room_epoch, id_namespace })
  }

  static open(environment: BoardEnvironment, cut?: HandoffCut): Board {
    const { journal, snapshot: saved } = room_read(environment.disk)
    const image = image_read(environment.disk)
    const events = BoardEvents.open(environment.disk, cut)
    const session = environment.session ?? board_default_id

    // A picture stays while a shape shows it, or a retained revision could put one back.
    // The rest go as the board opens: first their records, saved, and only then their files.
    // So does a video's record, while a shape shows the video; its file goes with the sweep.
    const pictures = BoardPictures.open(environment.disk)
    const states = saved.documents.map((document) => document.state)
    const named = pictures_named([...states, ...journal_records(journal)])
    const shown = videos_shown_named([...states, ...journal_records(journal)])
    const videos = new BoardVideos(environment.disk, environment.time, () => shown)
    const documents = saved.documents.filter(({ state }) => {
      return record_stays(state, session, { pictures, named, videos, shown })
    })
    const snapshot = { ...saved, documents }

    for (const event of events.chat().events) {
      const carried = [event.selection, event.crop, event.voice, event.video]
      carried.push(...(event.crops ?? []))

      if (carried.some((attachment) => attachment && attachment.session !== session)) {
        throw new StorageError('Selected chat attachments belong to a different board.')
      }
    }

    const board = new Board(environment, snapshot, image, events, journal, pictures)
    pictures.keep(named)

    // A video sent ahead of a message that never went, or left half arrived, goes as it would
    // have had the board stayed open.
    board.videos.sweep()
    return board
  }

  // Keep a picture and give the canvas its record. Both are on disk before the name is told.
  // A full board first lets go of the pictures nothing shows any more. A picture for a page
  // that already shows as many as a page holds is refused, unless that page shows it already.
  async picture_put(bytes: Uint8Array, page: string | null = null): Promise<PicturePut> {
    assert(!this.closed, 'pictures are kept only by an open board')
    assert(bytes.byteLength > 0, 'a picture has bytes')

    if (page !== null) {
      const shown = pictures_on_page(this.document_records(), page)

      if (shown.size >= pictures_page_max && !shown.has(sha256(bytes))) return 'page_full'
    }

    let kept = this.pictures.put(bytes)

    if (kept === 'full' && (await this.pictures_sweep()) > 0) kept = this.pictures.put(bytes)

    if (typeof kept === 'string') return kept

    if (!this.picture_kept(kept.hash)) {
      const asset = picture_asset(this.session, kept) as unknown as TLRecord
      await this.room.updateStore((store) => store.put(asset))
      this.save()
    }

    assert(this.picture_kept(kept.hash), 'a kept picture has its record on the canvas')
    return kept
  }

  picture_read(hash: string): Uint8Array | null {
    assert(!this.closed, 'pictures are read only from an open board')
    assert(typeof hash === 'string', 'a picture is asked for by name')
    return this.pictures.read(hash)
  }

  // A kept picture's size, without reading it.
  picture_info(hash: string): Picture | null {
    assert(!this.closed, 'pictures are asked about only on an open board')
    const picture = this.pictures.info(hash)
    assert(picture === null || picture.hash === hash, 'a picture answers to its own name')
    return picture
  }

  // Whether an image shape may name this picture: its file and its record are both here.
  picture_kept(hash: string): boolean {
    const picture = this.pictures.info(hash)
    assert(!this.closed, 'only an open board is asked what it keeps')
    assert(picture === null || picture.hash === hash, 'a picture answers to its own name')

    if (picture === null) return false

    const record = this.room.getRecord(picture_asset(this.session, picture).id)
    return picture_asset_proper(record, this.session, picture)
  }

  // Show a video the board keeps on the canvas: its record goes there, sized as its file
  // says. A video shape may then name it. Its bytes are not read, only its movie's header.
  async video_show(video: VideoKept): Promise<CanvasVideo | 'not_kept' | 'not_playable'> {
    assert(!this.closed, 'videos are shown only by an open board')
    assert(video.bytes > 0, 'a video has bytes')

    if (!this.videos.kept(video)) return 'not_kept'

    if (!canvas_video_playable(video.type)) return 'not_playable'

    const blob = await this.videos.blob(video)

    if (blob === null) return 'not_kept'

    const read = async (from: number, length: number) =>
      new Uint8Array(await blob.slice(from, from + length).arrayBuffer())
    const size = await mp4_picture_size(read, video.bytes)

    if (size === null || this.closed) return size === null ? 'not_playable' : 'not_kept'

    const shown: CanvasVideo = { ...video, ...size }

    if (this.video_shown(video.sha256) === null) {
      const asset = canvas_video_asset(this.session, shown) as unknown as TLRecord
      await this.room.updateStore((store) => store.put(asset))
      this.save()
    }

    assert(this.video_shown(video.sha256) !== null, 'a shown video has its record on the canvas')
    return shown
  }

  // The video a video shape may name: one the board keeps whole, with the board's own record
  // of it on the canvas. Null for any other.
  video_shown(hash: string): VideoKept | null {
    assert(!this.closed, 'only an open board is asked what it shows')
    const kept = video_hash_pattern.test(hash) ? this.videos.kept_named(hash) : null

    if (kept === null) return null

    assert(kept.sha256 === hash, 'a video answers to its own name')
    const record = this.room.getRecord(canvas_video_asset_id(hash) as TLRecord['id'])
    return canvas_video_asset_proper(record, this.session, kept) ? kept : null
  }

  // The videos video shapes show, or a retained revision could put back.
  private videos_on_canvas(): Set<string> {
    assert(!this.closed, 'only an open board is asked what it shows')
    const retained = this.native.records_retained()
    const shown = videos_shown_named([...this.document_records(), ...retained])
    assert(shown.size <= retained.length + this.document_records().length, 'a shape shows one')
    return shown
  }

  private asset_own(record: TLRecord): boolean {
    assert(record.typeName === 'asset', 'only an asset is asked about')
    assert(typeof record.id === 'string', 'a record is named')

    if (record.type === 'video') {
      const hash = picture_hash_of(record.id)
      const kept = hash === null ? null : this.videos.kept_named(hash)
      return kept !== null && canvas_video_asset_proper(record, this.session, kept)
    }

    const picture = this.pictures.info(picture_hash_of(record.id) ?? '')
    return picture !== null && picture_asset_proper(record, this.session, picture)
  }

  private async pictures_sweep(): Promise<number> {
    assert(!this.closed, 'only an open board lets pictures go')
    const retained = this.native.records_retained()
    const named = pictures_named([...this.document_records(), ...retained])
    const shown = this.videos_on_canvas()
    const kept = { pictures: this.pictures, named, videos: this.videos, shown }
    await this.room.updateStore((store) => {
      for (const record of store.getAll()) {
        if (!record_stays(record, this.session, kept)) store.delete(record.id)
      }
    })
    this.save()
    const dropped = this.pictures.keep(named)
    assert(dropped >= 0, 'a sweep never adds a picture')
    return dropped
  }

  session_open(
    session_id: string,
    role: Role,
    socket: WebSocketMinimal,
    guest: GuestStamp | null = null,
  ): boolean {
    assert(!this.closed, 'board is open')
    assert(session_id.length > 0, 'session id is not empty')
    const previous = this.sessions.get(session_id)

    if (previous) previous.socket.close()
    else if (this.sessions.size === sessions_count_max) return false

    this.sessions.set(session_id, { role, socket, guest })
    this.room.handleSocketConnect({
      sessionId: session_id,
      socket,
      isReadonly: role === 'stage',
      meta: { guest },
    })
    assert(this.sessions.size <= sessions_count_max, 'sessions are bounded')
    return true
  }

  session_message(session_id: string, socket: WebSocketMinimal, message: string): void {
    assert(!this.closed, 'board is open')
    assert(session_id.length > 0, 'messages identify their connection')
    assert(message.length <= sync_message_size_bytes_max, 'message is bounded')

    if (this.sessions.get(session_id)?.socket === socket) {
      this.room.handleSocketMessage(session_id, message)
    }
  }

  session_close(session_id: string, socket: WebSocketMinimal): void {
    assert(session_id.length > 0, 'a close identifies its connection')

    if (!this.closed && this.sessions.get(session_id)?.socket === socket) {
      this.sessions.delete(session_id)
      this.room.handleSocketClose(session_id)
    }
  }

  // Whether nothing here holds the board open: no page or stage connected, no picture or render
  // waited for, no edit being written. The registry closes a board idle for long enough.
  idle(): boolean {
    assert(!this.closed, 'only open rooms can be considered for eviction')
    assert(this.waiters.length <= fetch_waiters_count_max, 'waiting image readers are bounded')
    const waiting = this.waiters.length > 0 || !this.renders.idle()
    return this.sessions.size === 0 && !waiting && this.native.idle()
  }

  sessions_count(role: Role): number {
    let count = 0

    for (const session of this.sessions.values()) if (session.role === role) count += 1

    assert(count <= this.sessions.size, 'a role is a subset of sessions')
    return count
  }

  viewers_count(): number {
    assert(this.sessions.size >= 0, 'viewer count is non-negative')
    assert(this.sessions.size <= sessions_count_max, 'viewers fit the session cap')
    return this.sessions.size
  }

  document_state(): DocumentState {
    const clock = this.room.getCurrentDocumentClock()
    const cached = this.document_state_cached

    if (cached && cached.clock === clock) return cached

    const records = this.document_records()
    const state = { clock, hash: document_hash(records), shapes_count: shapes_count(records) }
    assert(state.shapes_count < records.length, 'a board holds more than its shapes')
    assert(document_hash_pattern.test(state.hash), 'hash is well formed')
    this.document_state_cached = state
    return state
  }

  shapes(): DocumentRecord[] {
    const shapes = this.document_records().filter((record) => record.typeName === 'shape')
    assert(shapes.length === this.document_state().shapes_count, 'shapes are counted once')
    return shapes
  }

  // A page's name as every screen shows it, kept to one short line, or null for no such page.
  page_name(id: string): string | null {
    const page = this.room.getRecord(id) as { typeName?: unknown; name?: unknown } | undefined

    if (page?.typeName !== 'page' || typeof page.name !== 'string') return null

    return page_name_clean(page.name)
  }

  // The names of the board's pages in the order its screens list them.
  page_names(): string[] {
    type Page = { typeName: string; name?: unknown; index?: unknown }
    const pages = (this.document_records() as Page[]).filter((one) => one.typeName === 'page')
    const placed = pages.sort((a, b) => (String(a.index) < String(b.index) ? -1 : 1))
    const names = placed.map((page) => page_name_clean(String(page.name ?? '')) ?? '–')
    assert(names.length === pages.length, 'every page has a name to show')
    assert(names.every((name) => !name.includes('\n')), 'a name is one line')
    return names
  }

  // The document record's meta, where a native revision leaves its marker for pages.
  native_document_meta(): unknown {
    const document = this.room.getRecord(TLDOCUMENT_ID)
    assert(document !== undefined, 'a board has its document')
    assert(document.typeName === 'document', 'the document id names the document')
    return (document as { meta?: unknown }).meta
  }

  private document_records(): DocumentRecord[] {
    return this.room.getCurrentSnapshot().documents.map((document) => document.state)
  }

  image_put(hash: string, bytes: Uint8Array, bounds: SketchBounds | null = null): boolean {
    assert(!this.closed, 'images are uploaded only to an open board')
    assert(document_hash_pattern.test(hash), 'an uploaded image identifies its document')
    assert(bytes.byteLength > 0, 'only a rendered image can replace the current one')
    assert(bytes.byteLength <= image_size_bytes_max, 'an image is bounded')
    assert(bounds === null || bounds_valid(bounds), 'bounds are a finite rectangle')

    // A superseded stage may finish uploading after another has published the current image.
    // Never displace that image: the new stage may already have verified and reused it.
    const current = this.document_state().hash

    if (this.image?.document_hash === current && hash !== current) return false

    const encoded = envelope_encode({ kind: 'image', label: hash, payload: bytes })
    this.environment.disk.write_atomic('drawing.image', encoded)
    this.image = { document_hash: hash, bytes }
    const result = this.image_current()

    if (result.kind === 'stale') return true

    for (const waiter of this.waiters.splice(0)) {
      this.environment.time.timeout_clear(waiter.timer)
      waiter.resolve(result)
    }

    assert(this.waiters.length === 0, 'every image waiter was settled')
    return true
  }

  image_get(): Promise<ImageResult> {
    assert(!this.closed, 'board is open')
    const result = this.image_current()

    if (result.kind !== 'stale') return Promise.resolve(result)

    if (this.sessions_count('stage') === 0) {
      return Promise.resolve({ kind: 'stale', reason: 'stage_absent' })
    }

    if (this.waiters.length === fetch_waiters_count_max) {
      return Promise.resolve({ kind: 'stale', reason: 'busy' })
    }

    return new Promise((resolve) => {
      const waiter: Waiter = {
        resolve,
        timer: this.environment.time.timeout_set(() => {
          const index = this.waiters.indexOf(waiter)
          assert(index >= 0, 'a waiter that times out is still waiting')
          this.waiters.splice(index, 1)
          resolve(this.image_current())
        }, fetch_wait_ms_max),
      }
      this.waiters.push(waiter)
      assert(this.waiters.length <= fetch_waiters_count_max, 'waiters are bounded')
    })
  }

  // Asks every open stage to render what a host named, and waits for the first answer.
  render(ask: RenderAsk): Promise<RenderResult> {
    assert(!this.closed, 'only an open board renders')
    const request = {
      ...ask,
      type: 'render' as const,
      id: crypto.randomUUID(),
      document_hash: this.document_state().hash,
    }
    return this.renders.ask(request, (message) => {
      let reached = 0

      for (const [session_id, session] of this.sessions) {
        if (session.role !== 'stage') continue

        this.room.sendCustomMessage(session_id, message)
        reached += 1
      }

      assert(reached <= this.sessions.size, 'a request reaches only open stages')
      return reached
    })
  }

  render_answer(id: string, answer: RenderAnswer): boolean {
    assert(!this.closed, 'only an open board takes an answer')
    assert(typeof id === 'string', 'an answer names its request')
    return this.renders.answer(id, answer)
  }

  // The ids of those named that are not shapes of this board.
  shapes_missing(ids: readonly string[]): string[] {
    assert(!this.closed, 'only an open board is asked what it holds')
    const missing = ids.filter((id) => this.room.getRecord(id)?.typeName !== 'shape')
    assert(missing.length <= ids.length, 'only named ids are missing')
    return missing
  }

  image_current(): ImageResult {
    const state = this.document_state()

    if (state.shapes_count === 0) return { kind: 'empty' }

    if (this.image && this.image.document_hash === state.hash) {
      assert(this.image.bytes.byteLength > 0, 'an available rendering contains image bytes')
      return { kind: 'image', ...this.image }
    }

    return { kind: 'stale', reason: 'stage_slow' }
  }

  queue_event(
    hash: string | null,
    request: EventRequest = {},
    png?: string,
    shared = false,
    picture?: string,
    more?: readonly string[],
  ) {
    assert(!this.closed, 'an evicted board cannot queue chat')
    const sketch = request.include_sketch !== false
    assert(sketch === (hash !== null), 'a sketch is named exactly when it goes')
    const selection = request.selection
    assert(!selection || !sketch, 'a scoped attachment never authorizes a whole sketch')
    // A recording names its request, with or without a picture or a video beside it, a video names
    // one it goes with pictures in, and a selection names one that carries a ghost-ink crop.
    const carried = request.voice ?? request.video ?? (selection ? undefined : request.crop)
    const named =
      carried?.sha256.slice(0, 16) ?? selection?.hash ?? hash ?? this.document_state().hash
    const replay = this.events.replay('sketch_notify', named, request)

    if (replay !== null) return replay

    // A video is sent ahead of its message: the board must still hold it whole. A retry of a
    // request already made is answered above, whether or not its video has since gone.
    if (request.video && !this.videos.kept(request.video)) return 'video_missing'

    if (selection && selection.session !== this.session) return 'stale_selection'

    const selected_shapes =
      selection && selection_read(selection.ids, (id) => this.room.getRecord(id))

    if (typeof selected_shapes === 'string') return selected_shapes

    if (selected_shapes && document_hash(selected_shapes) !== named) return 'stale_selection'

    const current = sketch ? this.document_state() : null

    if (current && current.hash !== named) return 'syncing'

    if (current && this.clock_saved !== current.clock) this.save()

    assert(!current || this.clock_saved === current.clock, 'the referenced sketch is durable')
    assert(!current || !selected_shapes, 'a selection is independent of unrelated room changes')
    const context = {
      shared,
      png,
      picture,
      more,
      revision_sent: this.native.revision,
      shapes_count: current?.shapes_count,
      selected_shapes,
    }
    const now = this.environment.time.now_ms()
    const result = this.events.queue(
      'sketch_notify',
      named,
      now,
      crypto.randomUUID(),
      request,
      context,
    )
    assert(this.native.revision === context.revision_sent, 'a Send is never an edit')

    if (typeof result !== 'string') this.takes_words_keep()

    return result
  }

  // Enqueue a frozen, owner-approved guest draft directly from its frozen shape snapshot (never
  // re-reading live canvas shapes, so a guest cannot swap content between preview and Accept).
  queue_accepted_guest_draft(
    draft: {
      readonly request_id: string
      readonly text: string
      readonly guest_name: string
      readonly bundle_hash: string
      readonly shapes: readonly DocumentRecord[]
    },
    shared = false,
  ) {
    assert(!this.closed, 'an evicted board cannot queue an accepted draft')
    assert(draft.text.length > 0, 'an accepted guest draft carries words')
    const has_shapes = draft.shapes.length > 0
    const hash = has_shapes ? document_hash(draft.shapes) : this.document_state().hash
    const selection = has_shapes
      ? { session: this.session, ids: draft.shapes.map((s) => s.id), hash }
      : undefined
    const request: EventRequest = {
      request_id: draft.request_id,
      text: draft.text,
      include_sketch: false,
      ...(selection !== undefined && { selection }),
    }
    const context = {
      shared,
      revision_sent: this.native.revision,
      ...(has_shapes && { selected_shapes: [...draft.shapes] }),
    }
    return this.events.queue(
      'sketch_notify',
      hash,
      this.environment.time.now_ms(),
      crypto.randomUUID(),
      request,
      context,
    )
  }

  // A request that sends takes is given their words once every take it names has been heard,
  // so the chat and Home show what was said, not the take's line. A take already gone gives
  // nothing: its request keeps its line.
  takes_words_keep(): void {
    assert(!this.closed, 'board is open')

    for (const event of this.events.takes_unheard()) {
      const said = takes_named(event.text).map((id) => this.takes.said(id))

      if (said.some((words) => words === null)) continue

      const all = [...said.join(' ').replace(/\s+/gu, ' ').trim()]
      const words = all.slice(0, text_code_points_max).join('').trim()
      assert([...words].length <= text_code_points_max, 'the words fit a request')

      if (words !== '') this.events.takes_heard(event.id, words)
    }
  }

  // One agent asks another, in words alone: the request waits for that agent, as the person's do.
  // An agent of another board of the project comes with that board, and how far the requests
  // it holds there have come.
  ask(
    by: BoardMember,
    to: BoardMember,
    request_id: string,
    text: string,
    from?: { board: string; held: number },
  ) {
    assert(!this.closed, 'an evicted board cannot queue chat')
    assert(from === undefined ? by.id !== to.id : from.board !== this.session, 'asks another')
    const request = { request_id, text, include_sketch: false }
    const now = this.environment.time.now_ms()
    const hash = this.document_state().hash
    const id = crypto.randomUUID()
    const result =
      from === undefined
        ? this.events.ask({ by, to }, hash, now, id, request)
        : this.events.ask({ by, to, board: from.board }, hash, now, id, request, from.held)
    assert(typeof result === 'string' || result.asked?.to.id === to.id, 'asked of the one named')
    return result
  }

  say(key: string, text: string, author?: BoardMember) {
    assert(!this.closed, 'board is open')
    return this.events.say(key, text, this.environment.time.now_ms(), author)
  }

  event_ack(
    id: string,
    state: EventState,
    message?: string,
    member?: string,
    draft?: string,
    heard?: string,
    said?: string,
  ) {
    assert(!this.closed, 'board is open')
    const revision = this.native.revision
    const answered = {
      revision,
      now_ms: this.environment.time.now_ms(),
      page: (event: BoardEvent) => this.native.answer_page(event, revision),
    }
    const result = this.events.ack(id, state, message, answered, member, draft, heard, said)
    assert(typeof result === 'string' || result.id === id, 'an acknowledgement names its event')
    return result
  }

  // The person stops a request: see `BoardEvents.stop`.
  event_stop(id: string) {
    assert(!this.closed, 'board is open')
    const result = this.events.stop(id, this.environment.time.now_ms())
    assert(typeof result === 'string' || result.id === id, 'a stop names its request')
    return result
  }

  // The person ticks an answer as checked: see `BoardEvents.check`.
  event_check(id: string, checked: boolean) {
    assert(!this.closed, 'board is open')
    const result = this.events.check(id, checked, this.environment.time.now_ms())
    assert(typeof result === 'string' || result.id === id, 'a tick names its request')
    return result
  }

  private save_schedule(): void {
    if (this.closed || this.room.getCurrentDocumentClock() === this.clock_saved) return

    const { time } = this.environment
    const now_ms = time.now_ms()
    this.save_deadline_ms ??= now_ms + save_delay_ms_max
    assert(this.save_deadline_ms <= now_ms + save_delay_ms_max, 'the deadline never moves out')

    if (this.save_timer !== null) time.timeout_clear(this.save_timer)

    const delay_ms = Math.max(0, Math.min(save_delay_ms, this.save_deadline_ms - now_ms))
    assert(delay_ms <= save_delay_ms, 'a save is never postponed past its delay')
    this.save_timer = time.timeout_set(() => this.save(), delay_ms)
  }

  private save(): void {
    assert(!this.closed, 'board is open')
    const { disk, time } = this.environment

    if (this.save_timer !== null) time.timeout_clear(this.save_timer)

    this.save_timer = null
    this.save_deadline_ms = null
    snapshot_save(disk, this.room.getCurrentSnapshot())
    this.clock_saved = this.room.getCurrentDocumentClock()
  }

  close(): void {
    assert(!this.closed, 'an open board is closed once')

    if (this.room.getCurrentDocumentClock() !== this.clock_saved) this.save()

    assert(this.room.getCurrentDocumentClock() === this.clock_saved, 'nothing is unsaved')
    this.destroy()
  }

  destroy(): void {
    assert(!this.closed, 'board is destroyed once')
    this.closed = true
    const { time } = this.environment

    if (this.save_timer !== null) time.timeout_clear(this.save_timer)

    this.save_timer = null

    for (const waiter of this.waiters.splice(0)) {
      time.timeout_clear(waiter.timer)
      waiter.resolve({ kind: 'stale', reason: 'busy' })
    }

    this.renders.close()
    this.sessions.clear()
    this.room.close()
    assert(this.waiters.length === 0, 'no image fetch is left waiting')
    assert(this.room.isClosed(), 'the room is closed')
  }
}

function snapshot_save(disk: Disk, snapshot: RoomSnapshot): void {
  const payload = new TextEncoder().encode(JSON.stringify(snapshot))
  disk.write_atomic('board.snapshot', envelope_encode({ kind: 'board', label: '-', payload }))
  const written = disk.read('board.snapshot')
  assert(written !== null, 'saved board exists')
  const decoded = envelope_decode(written, 'board')
  assert(decoded.ok, 'saved board decodes')
  assert(decoded.envelope.payload.byteLength === payload.byteLength, 'saved board is whole')
  assert(Buffer.compare(decoded.envelope.payload, payload) === 0, 'saved board matches this room')
}

function room_read(disk: Disk) {
  const journal = journal_read(disk)
  const bytes = disk.read('board.snapshot')

  if (!journal || !bytes)
    throw new StorageError('Missing native journal or snapshot. Restore storage.')

  for (const name of [
    'cleaned.state',
    'ideas.state',
    'interpretation.archive',
    'ideas.archive',
    'canvas.archive',
  ] as const) {
    if (disk.read(name) !== null) throw new StorageError(`Unexpected native board file: ${name}.`)
  }

  const decoded = envelope_decode(bytes, 'board')

  if (!decoded.ok) throw new StorageError(`board.snapshot is damaged: ${decoded.reason}`)

  let snapshot: RoomSnapshot

  try {
    snapshot = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload),
    )
  } catch {
    throw new StorageError('board.snapshot is not UTF-8 JSON.')
  }

  const saved_clock = snapshot?.clock ?? snapshot?.documentClock ?? NaN
  const clock = Math.max(saved_clock, snapshot?.documentClock ?? 0) + restart_clock_jump

  if (
    !Array.isArray(snapshot?.documents) ||
    !Number.isSafeInteger(saved_clock) ||
    !Number.isSafeInteger(clock) ||
    snapshot.documents.some((item) => !item?.state)
  ) {
    throw new StorageError('Invalid saved room or restart clock.')
  }

  const view = room_view_create(snapshot, journal.room_epoch)

  if (
    !view.ok ||
    !view.view.documents.has(TLDOCUMENT_ID) ||
    !snapshot.documents.some(({ state }) => state.typeName === 'page')
  ) {
    throw new StorageError('Invalid native room records.')
  }

  assert(clock > saved_clock, 'a restarted room cannot reuse a previous timeline')
  return {
    journal,

    // The room has one clock, the document's, and that is the one that jumps.
    snapshot: {
      ...snapshot,
      clock,
      documentClock: clock,
      tombstones: {},
      tombstoneHistoryStartsAtClock: clock,
    },
  }
}

// The room's records, in memory. The library tells of a change a moment after it lands; the
// board hears of it as it lands, so a save is owed from that instant and nothing between a
// change and its notice can lose it.
class SavedStorage extends InMemorySyncStorage<TLRecord> {
  constructor(
    snapshot: RoomSnapshot,
    private readonly changed: () => void,
  ) {
    super({ snapshot })
    assert(Array.isArray(snapshot.documents), 'a saved room lists its records')
    assert(typeof changed === 'function', 'the board hears of each change')
  }

  override transaction<T>(
    callback: TLSyncStorageTransactionCallback<TLRecord, T>,
    options?: TLSyncStorageTransactionOptions,
  ): TLSyncStorageTransactionResult<T, TLRecord> {
    const before = this.getClock()
    const result = super.transaction(callback, options)
    assert(result.documentClock >= before, 'the document clock never rewinds')

    if (result.documentClock !== before) this.changed()

    return result
  }
}

function image_read(disk: Disk): Image | null {
  const bytes = disk.read('drawing.image')

  if (bytes === null) return null

  const decoded = envelope_decode(bytes, 'image')

  if (!decoded.ok || !document_hash_pattern.test(decoded.envelope.label)) return null

  if (decoded.envelope.payload.byteLength === 0) return null

  return { document_hash: decoded.envelope.label, bytes: decoded.envelope.payload }
}

export function bounds_valid(value: unknown): value is SketchBounds {
  if (value === null || typeof value !== 'object') return false

  const bounds = value as Record<string, unknown>
  const finite = [bounds.x, bounds.y, bounds.w, bounds.h].every((number) => {
    return (
      typeof number === 'number' &&
      Number.isFinite(number) &&
      Math.abs(number) <= image_bounds_units_max
    )
  })
  return finite && (bounds.w as number) >= 0 && (bounds.h as number) >= 0
}

type Stays = Parameters<typeof asset_stays>[0]
type Kept = {
  pictures: BoardPictures
  named: ReadonlySet<string>
  videos: BoardVideos
  shown: ReadonlySet<string>
}

// Whether a record stays on the canvas: an asset only as the board's own record of a picture
// or video it keeps and a shape shows.
function record_stays(record: Stays, session: string, kept: Kept): boolean {
  assert(session.length > 0, 'a canvas belongs to a board')

  if (record.typeName === 'asset' && record.type === 'video') {
    return video_asset_stays(record, session, kept.videos, kept.shown)
  }

  return asset_stays(record, session, kept.pictures, kept.named)
}

type ShapeAuth = Parameters<NonNullable<TLRecordAuthorizers<TLRecord, SyncMeta>['shape']>>[0]

// Server-side shape authorization: owner writes check media ownership; guest writes are locked
// out of owner/other-guest shapes, stripped of scripts, bounded in count, and stamped as guest.
function shape_authorize(
  args: ShapeAuth,
  kept: (hash: string) => boolean,
  shown: (hash: string) => boolean,
  guest_count: () => number,
): ShapeAuth['next'] | ShapeAuth['prev'] {
  assert(typeof kept === 'function' && typeof shown === 'function', 'media checks are provided')
  const guest = args.session.meta.guest

  if (guest === null) {
    return args.next === null
      ? args.prev
      : picture_shape_problem(args.next, kept, false, shown)
        ? null
        : args.next
  }

  if (args.type === 'delete') {
    return shape_guest_stamp(args.prev)?.id === guest.id ? args.prev : null
  }

  if (shape_has_script(args.next)) return null

  if (args.type === 'update') {
    if (shape_guest_stamp(args.prev)?.id !== guest.id) return null
    const next_stamp = shape_guest_stamp(args.next)
    if (next_stamp === null || next_stamp.id !== guest.id || next_stamp.name !== guest.name) {
      return null
    }
    if (picture_shape_problem(args.next, kept, false, shown)) return null
    return args.next
  }

  if (guest_count() >= guest_shapes_max) return null
  if (picture_shape_problem(args.next, kept, false, shown)) return null

  const stamped = shape_as_guest(args.next, guest)
  assert(shape_guest_stamp(stamped)?.id === guest.id, 'guest shape carries server stamp')
  return stamped
}

function shape_has_script(record: { readonly meta?: Record<string, unknown> }): boolean {
  assert(record !== null && typeof record === 'object', 'shape record is an object')
  const meta = record.meta
  const found = meta !== undefined && meta !== null && typeof meta === 'object' && 'script' in meta
  assert(typeof found === 'boolean', 'script check returns a boolean')
  return found
}
