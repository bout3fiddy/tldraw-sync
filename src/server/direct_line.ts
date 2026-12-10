// The computer's end of one device's own line (direct.ts): a channel straight from a paired
// device's page, with no handshake server between. What the page sends is put together from its
// parts (line_parts.ts) and carried to this board's relay listener like anything from elsewhere
// (relay_carrier.ts), as the device this line was opened for: the page names no device and no
// origin of its own, and whichever it sends is left out. A page that breaks the rules of the line,
// or says nothing for long, loses it.

import { assert } from '../shared/assert'
import {
  PartsJoiner,
  line_pong,
  line_silent_ms_max,
  line_word,
  parts_cut,
} from '../shared/line_parts'
import { device_cookie, type Header } from '../shared/relay_frames'
import { RelayCarrier } from './relay_carrier'

export type LineOptions = {
  // The relay listener, http://127.0.0.1:<port>, and the origin its pages have.
  readonly local: string
  readonly origin: string
  // The paired device at the far end: its token, as its cookie holds it.
  readonly device: string
  // One message for the far end. Called only while the channel is open.
  readonly send: (part: Uint8Array) => void
  // The line is over from this side: the channel is to be closed.
  readonly drop: (reason: string) => void
  readonly now_ms: () => number
}

// What a page may not say of itself on its own line: who it is, where it is from, and what only
// this computer's own lines say.
const stamped = new Set(['cookie', 'origin', 'authorization', 'x-board-device', 'x-board-road'])

export function line_head(headers: readonly Header[], device: string, origin: string): Header[] {
  assert(/^[0-9a-f]{64}$/.test(device), 'a line is opened for a device by its token')
  assert(origin.startsWith('https://'), 'a line is opened from a page of the handshake server')
  // Nor what the browser says of a request, nor what the relay says to its own listener.
  const theirs = (name: string) => name.startsWith('sec-fetch-') || name.startsWith('x-relay-')
  const kept = headers.filter(([name]) => !stamped.has(name) && !theirs(name))
  const head: Header[] = [...kept, ['cookie', `${device_cookie}=${device}`], ['origin', origin]]
  assert(head.filter(([name]) => name === 'cookie').length === 1, 'one device, said once')
  assert(head.filter(([name]) => name === 'origin').length === 1, 'one origin, said once')
  return head
}

export class DirectLine {
  private readonly carrier: RelayCarrier
  private readonly joiner = new PartsJoiner()
  private heard_ms: number
  private over = false

  constructor(private readonly options: LineOptions) {
    assert(/^[0-9a-f]{64}$/.test(options.device), 'a line has its device')
    assert(options.origin.startsWith('https://'), 'a line has the origin of its page')
    this.heard_ms = options.now_ms()
    this.carrier = new RelayCarrier({
      local: options.local,
      send: (bytes) => {
        if (this.over) return
        for (const part of parts_cut(bytes)) options.send(part)
      },
      left: (reason) => this.end(reason),
      head: (headers) => line_head(headers, options.device, options.origin),
    })
  }

  get device(): string {
    return this.options.device
  }

  get ended(): boolean {
    return this.over
  }

  // One message from the page.
  heard(part: Uint8Array): void {
    if (this.over) return
    assert(part instanceof Uint8Array, 'a message is bytes')
    this.heard_ms = this.options.now_ms()
    const word = line_word(part)

    if (word === 'ping') return this.options.send(line_pong)
    if (word === 'pong') return this.end('a pong from a page')

    const whole = this.joiner.take(part)

    if (whole === null) return
    if (!(whole instanceof Uint8Array)) return this.end(whole.refused)

    this.carrier.heard(whole)
  }

  // Looked at now and then: a page silent too long has gone without saying so.
  silent(): boolean {
    assert(line_silent_ms_max > 0, 'silence is measured against a bound')
    // A clock put back makes a line heard "later" than now: it is not silent for that.
    const quiet_ms = this.options.now_ms() - this.heard_ms
    assert(Number.isFinite(quiet_ms), 'silence is a length of time')
    return !this.over && quiet_ms > line_silent_ms_max
  }

  // The channel closed, or this side ends the line: everything it carried ends with it.
  end(reason: string | null = null): void {
    if (this.over) return
    this.over = true
    this.carrier.closed()
    assert(this.carrier.core.streams_open === 0, 'an ended line carries nothing')
    if (reason !== null) this.options.drop(reason)
  }
}
