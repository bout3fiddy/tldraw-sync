// The person's asks a board keeps past its last 64 requests (`events.state` holds only those),
// so Home counts a whole week and draws two (board_asks.ts). An ask is kept here when the board
// lets its request go, as one line: its name, who had it, where and when. Its words, steps and
// answer go with the request.

import { assert } from '../shared/assert'
import {
  ask_kept,
  ask_kept_valid,
  asks_kept_max,
  type AskKept,
} from '../shared/board_asks'
import type { BoardEvent } from '../shared/whiteboard'
import {
  asks_kept_bytes_max,
  envelope_decode,
  envelope_encode,
  StorageError,
  type Disk,
} from './storage'

const file = 'asks.state'

// What was saved, checked whole. Never there before the first ask ended.
export function asks_kept_read(disk: Disk): readonly AskKept[] {
  const bytes = disk.read(file)

  if (bytes === null) return []

  if (bytes.length > asks_kept_bytes_max) throw new StorageError('Oversized asks file.')

  const decoded = envelope_decode(bytes, 'asks')

  if (!decoded.ok) throw new StorageError('Damaged asks file.')

  let saved: unknown

  try {
    saved = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
  } catch {
    throw new StorageError('Asks file is not JSON.')
  }

  const asks = (saved as { asks?: unknown } | null)?.asks

  if (!Array.isArray(asks) || asks.length > asks_kept_max || !asks.every(ask_kept_valid)) {
    throw new StorageError('Asks file holds an ask that is not one.')
  }

  if (new Set(asks.map((ask) => ask.id)).size !== asks.length) {
    throw new StorageError('Asks file holds an ask twice.')
  }

  assert(asks.length <= asks_kept_max, 'what is read is bounded')
  return asks
}

// The asks kept with one more the board has let go of, in place of any it kept of it before:
// the newest `asks_kept_max`, newest first.
export function asks_kept_add(kept: readonly AskKept[], event: BoardEvent): readonly AskKept[] {
  assert(kept.length <= asks_kept_max, 'a board keeps a bounded history')
  const added = ask_kept(event)
  const next = [added, ...kept.filter((one) => one.id !== added.id)]
    .sort((a, b) => b.at_ms - a.at_ms)
    .slice(0, asks_kept_max)
  assert(next.length <= asks_kept_max, 'the oldest go first')
  assert(new Set(next.map((one) => one.id)).size === next.length, 'each ask is kept once')
  return next
}

export function asks_kept_write(disk: Disk, kept: readonly AskKept[]): void {
  assert(kept.length > 0 && kept.length <= asks_kept_max, 'a board keeps a bounded history')
  assert(kept.every(ask_kept_valid), 'what is written is read back')
  const payload = new TextEncoder().encode(JSON.stringify({ asks: kept }))
  assert(payload.length <= asks_kept_bytes_max - 1024, 'the asks fit their file')
  disk.write_atomic(file, envelope_encode({ kind: 'asks', label: '-', payload }))
}
