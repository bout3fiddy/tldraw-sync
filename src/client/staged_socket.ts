// The board's connection as the sync client sees it, with one difference: a large drawing
// the board sends in parts (`src/server/opening_parts.ts`) is taken in a part at a time. The
// first part opens the board. The rest are held here and told a batch at a time, between
// frames, as patches the client takes like any other.
//
// Only this page's first connection asks for parts: a page that already holds a drawing has
// edits and a view of its own, and takes what the board has whole.
//
// The client is never told anything out of order. What the board says while batches are
// waiting is held back until they are in, unless it cannot touch them: another page's cursor,
// the board's plain yes or no to this page's own edit, or its answer to a ping. And a page is
// never left with part of a drawing: if the connection is lost before every batch is known
// to be in the store, the next connection asks for the whole drawing again.

import type { TLPersistentClientSocket } from '@tldraw/sync-core'
import { assert } from '../shared/assert'

type OpenDiff = Readonly<Record<string, unknown>>
type Message = { readonly type?: unknown } & Record<string, unknown>
type Socket = TLPersistentClientSocket<object, object>
type Listener = (message: object) => void

// Runs `run` once, later, and returns how to call that off.
export type Later = (run: () => void) => () => void

// A clock no board has reached: the board answers it with the whole drawing.
export const clock_unreached = Number.MAX_SAFE_INTEGER

const presence_prefix = 'instance_presence:'

// Turns given to the page after an opening, to mount and paint, before the first batch.
export const turns_before_rest = 4

// Turns to wait for the last batch to be seen in the store before asking again.
const looks_max = 600

// Whether a message from the board can be told before waiting batches: it changes nothing
// they hold, and nothing that could come to refer to them.
export function message_aside(message: Message): boolean {
  if (message.type === 'pong') return true

  const items = message.type === 'data' ? message.data : [message]

  if (!Array.isArray(items)) return false

  return items.every((item: Message) => {
    if (item.type === 'push_result') return item.action === 'commit' || item.action === 'discard'

    if (item.type !== 'patch' || item.diff === null || typeof item.diff !== 'object') return false

    return Object.keys(item.diff).every((id) => id.startsWith(presence_prefix))
  })
}

export class StagedSocket implements Socket {
  private readonly listeners = new Set<Listener>()
  // Batches the board has sent that the client has not been told, and how many are to come.
  private rest: readonly OpenDiff[] = []
  private due = 0
  private clock = 0

  // Whether the store may hold part of a drawing, and the last record of the last batch
  // told: the drawing is whole once every batch is told and the store has that record.
  private partial = false
  private hurried = false
  private last = ''
  private has: ((id: string) => boolean) | null = null
  private call_off = () => {}
  private looks = 0
  private waited = 0
  private readonly stop: () => void

  constructor(
    private readonly inner: Socket,
    private readonly later: Later,
    private readonly whole: { set(value: boolean): void },
  ) {
    assert(typeof later === 'function', 'batches are paced by the page')
    const unheard = inner.onReceiveMessage((message) => this.receive(message as Message))

    // Nothing is told to a client that is not connected: what waited is asked for again.
    const unwatched = inner.onStatusChange((event) => {
      if (event.status !== 'online') this.halt()
    })
    this.stop = () => {
      unheard()
      unwatched()
    }
    assert(typeof unheard === 'function', 'the connection can be let go')
  }

  get connectionStatus() {
    return this.inner.connectionStatus
  }

  // Given once the store exists, so the last batch can be seen to have arrived.
  watch(has: (id: string) => boolean): void {
    assert(typeof has === 'function', 'the store answers by id')
    this.has = has
    assert(this.has === has, 'the store is watched')
  }

  // A page that may hold part of a drawing asks for all of it, whatever it last saw.
  sendMessage(message: object): void {
    const asked = message as Message
    const partial = asked.type === 'connect' && this.partial
    assert(asked !== null && typeof asked === 'object', 'a message is an object')

    if (partial) this.halt()

    this.inner.sendMessage(partial ? { ...asked, lastServerClock: clock_unreached } : message)
    assert(!partial || this.rest.length === 0, 'batches of a lost opening are let go')
  }

  onReceiveMessage = (listener: Listener) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  onStatusChange: Socket['onStatusChange'] = (listener) => this.inner.onStatusChange(listener)

  restart(): void {
    this.inner.restart()
  }

  close(): void {
    this.halt()
    this.stop()
    this.inner.close()
  }

  // Everything still waiting, now: the page is about to show another view.
  finish(): void {
    assert(this.rest.length === 0 || this.partial, 'batches belong to a staged opening')
    this.hurried = this.partial

    if (this.rest.length === 0) return

    this.last = Object.keys(this.rest.at(-1)!).at(-1) ?? this.last

    const data = this.rest.map((diff) => ({
      type: 'patch',
      diff,
      serverClock: this.clock,
    }))
    this.rest = []
    this.tell({ type: 'data', data })
    assert(this.rest.length === 0, 'nothing waits after finishing')
  }

  private tell(message: object): void {
    assert(message !== null && typeof message === 'object', 'a message is an object')

    for (const listener of [...this.listeners]) listener(message)

    assert(this.listeners.size >= 0, 'listeners may leave while being told')
  }

  // Stops pacing and lets waiting batches go. The store stays partial until it is confirmed.
  private halt(): void {
    this.call_off()
    this.call_off = () => {}
    this.rest = []
    this.due = 0
    assert(this.rest.length === 0, 'nothing waits after a halt')
  }

  private receive(message: Message): void {
    assert(message !== null && typeof message === 'object', 'the board sends objects')

    if (message.type === 'connect') return this.open(message)

    if (this.batch_read(message)) return

    if (this.rest.length > 0 && !message_aside(message)) this.finish()

    this.clock_read(message)
    this.tell(message)
    assert(this.rest.length === 0 || message_aside(message), 'order is kept')
  }

  // Batches are told at the newest clock the client has seen, so its clock never runs back.
  private clock_read(message: Message): void {
    const items = message.type === 'data' && Array.isArray(message.data) ? message.data : [message]
    assert(items.length >= 0, 'a message carries its items')

    for (const item of items as Message[]) {
      if (typeof item.serverClock === 'number') this.clock = Math.max(this.clock, item.serverClock)
    }

    assert(Number.isFinite(this.clock), 'the clock is a number')
  }

  // A batch of a drawing sent in parts is kept for its turn, and is not the client's to see.
  private batch_read(message: Message): boolean {
    const data = message.type === 'custom' ? (message.data as Message | null) : null
    const diff = data !== null && typeof data === 'object' ? data.diff : null

    if (diff === null || typeof diff !== 'object' || typeof data?.part !== 'number') return false

    // One that is not due belongs to a connection this page has let go of.
    if (this.due === 0) return true

    this.due -= 1
    this.rest = [...this.rest, diff as OpenDiff]
    assert(this.partial, 'a batch that is due belongs to a staged opening')

    if (this.hurried) this.finish()

    return true
  }

  private open(message: Message): void {
    this.halt()
    const { parts, ...opening } = message
    const plain = message.hydrationType === 'wipe_all' && typeof message.serverClock === 'number'
    const staged = plain && Number.isInteger(parts) && (parts as number) > 0
    assert(message.type === 'connect', 'only an opening comes in parts')

    if (!staged) {
      // A whole drawing replaces whatever the store had. A reconnection's changes do not.
      if (plain) this.confirmed()

      return this.tell(opening)
    }

    this.whole.set(false)
    this.partial = true
    this.hurried = false
    this.due = parts as number
    this.last = ''
    this.clock = message.serverClock as number
    this.waited = 0
    this.looks = 0
    this.tell(opening)
    this.call_off = this.later(this.step)
  }

  private confirmed(): void {
    this.partial = false
    this.whole.set(true)
    assert(this.rest.length === 0, 'a whole drawing has nothing waiting')
  }

  // One batch a turn, then a look each turn until the store holds the last record.
  private readonly step = (): void => {
    const [batch, ...rest] = this.rest
    const told = this.due === 0 && batch === undefined
    assert(this.partial, 'steps belong to a staged opening')

    // The board is drawn before anything it does not show is taken in.
    if (batch !== undefined && (this.has === null || this.waited < turns_before_rest)) {
      this.waited += 1
    } else if (batch !== undefined) {
      this.rest = rest
      this.last = Object.keys(batch).at(-1) ?? this.last
      this.tell({ type: 'data', data: [{ type: 'patch', diff: batch, serverClock: this.clock }] })
      this.looks = 0
    } else if (told && this.has?.(this.last) === true) {
      return this.confirmed()
    } else if (++this.looks > looks_max) {
      // A batch never came, or its last record was removed as it did. Ask for everything.
      this.looks = 0
      return this.inner.restart()
    }

    this.call_off = this.later(this.step)
  }
}
