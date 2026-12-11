// Which channel of a line a frame crosses on. A line (client/direct_line.ts,
// server/direct_line.ts) has the channel it was made on, `board`, and may have a second, `live`,
// for its live connections: a channel keeps its own messages in order and waits on no other, so
// a picture held up on its way holds up no stroke. A stream keeps to one channel from its first
// frame to its last, since only within a channel is order kept: a live connection the page
// opens on `live` is answered there, and everything else goes on `board`. Frames of different
// streams may then arrive in another order than they were sent, which every stream already
// allows: one for a stream that is over is let fall (relay_client_core.ts, relay_visitor.ts).
// The count of streams does not: an opening may be heard before the end that made room for
// it, so the computer takes twice what the page may open (direct_line.ts).

import { assert } from './assert'
import { frame, streams_max } from './relay_frames'

export type Lane = 'board' | 'live'
export const lane_label: Record<Lane, string> = { board: 'board', live: 'live' }

const ends = (type: number) => type === frame.ws_close || type === frame.abort

export class Lanes {
  // The streams on `live`: opened there, and not yet ended by either side.
  private readonly live = new Set<number>()

  get live_streams(): number {
    assert(this.live.size <= 2 * streams_max, 'the streams kept are bounded')
    return this.live.size
  }

  // The channel for a frame this side sends. `opens_live`: whether a live connection this frame
  // opens may go on `live`, which is the page's to say, as it alone opens streams.
  sent(bytes: Uint8Array, opens_live: boolean): Lane {
    assert(typeof opens_live === 'boolean', 'a second channel is there or is not')
    const { type, id } = head(bytes)
    if (type === frame.ws_open && opens_live) this.add(id)
    const lane: Lane = this.live.has(id) ? 'live' : 'board'
    // After its last frame a side says no more of a stream.
    if (ends(type)) this.live.delete(id)
    assert(!ends(type) || !this.live.has(id), 'a stream ended is kept no longer')
    return lane
  }

  // A frame the far side sent, on the channel it came by, before it is acted on.
  heard(bytes: Uint8Array, lane: Lane): void {
    assert(lane === 'board' || lane === 'live', 'a frame came by one of the two channels')
    const { type, id } = head(bytes)
    if (type === frame.ws_open && lane === 'live') this.add(id)
    // What may still be said of a stream the far side ended carries nothing: any channel does.
    if (ends(type)) this.live.delete(id)
    assert(!ends(type) || !this.live.has(id), 'a stream ended is kept no longer')
  }

  private add(id: number): void {
    assert(Number.isInteger(id) && id >= 0, 'a stream has a whole id')
    // A side that opens more than a line carries is cut off by the line itself, at this frame.
    if (this.live.size < 2 * streams_max) this.live.add(id)
    assert(this.live.size <= 2 * streams_max, 'the streams kept are bounded')
  }
}

// A frame's type and stream, as frame_encode lays them out. One too short to have them is of
// no stream: it goes, or came, by `board`, and is refused when it is read.
function head(bytes: Uint8Array): { type: number; id: number } {
  assert(bytes instanceof Uint8Array, 'a frame is bytes')
  if (bytes.length < 5) return { type: 0, id: 0 }
  const id = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1)
  assert(id >= 0 && id <= 0xffff_ffff, 'a stream id fits')
  return { type: bytes[0]!, id }
}
