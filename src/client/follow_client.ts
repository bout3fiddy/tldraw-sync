// One live-follow client for the whole browser tab: long-polls `/api/follow` while the `follow`
// flag is on, applies remote place, read marks and unsent drafts without echo loops, and serializes
// local updates back to the host. Does nothing at all while the flag is off.

import { useEffect, useState } from 'react'
import { chat_wait_ms } from '../shared/constants'
import {
  follow_draft_key,
  follow_state_valid,
  path_follow,
  type FollowDraftPatch,
  type FollowPatch,
  type FollowPlace,
  type FollowPlacePatch,
  type FollowReadPatch,
  type FollowReads,
  type FollowState,
} from '../shared/follow_state'
import { page_write } from './page_generation'
import { on_return } from './reconnect_watch'
import { signal_within } from './signal_within'

export type RemoteDraft = {
  readonly board: string
  readonly chat: string | null
  readonly text: string
}

type PlaceListener = (place: FollowPlace, initial: boolean) => void
type ReadsListener = (reads: Readonly<Record<string, FollowReads>>) => void
type DraftListener = (draft: RemoteDraft, initial: boolean) => void

const request_timeout_ms = 5000
const poll_timeout_ms = chat_wait_ms + request_timeout_ms
const poll_retry_ms = 1500
const poll_pause_ms = 50
const draft_debounce_ms = 200
const queue_max = 32

function writer_create(): string {
  const bytes = new Uint8Array(8)
  globalThis.crypto?.getRandomValues(bytes)
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `tab_${hex || '0000000000000000'}`
}

function draft_key_split(key: string): { readonly board: string; readonly chat: string | null } {
  const colon = key.indexOf(':')
  return colon < 0
    ? { board: key, chat: null }
    : { board: key.slice(0, colon), chat: key.slice(colon + 1) }
}

class FollowHub {
  private readonly writer = writer_create()
  private enabled = false
  private since: number | null = null
  private state: FollowState | null = null
  private applied_place_seq = 0
  private readonly applied_draft_seq = new Map<string, number>()

  private flying: AbortController | null = null
  private timer = 0
  private unreturned: (() => void) | null = null
  private again = false

  private readonly place_listeners = new Set<PlaceListener>()
  private readonly reads_listeners = new Set<ReadsListener>()
  private readonly draft_listeners = new Set<DraftListener>()

  private readonly queue: FollowPatch[] = []
  private sending = false
  private readonly draft_timers = new Map<string, number>()
  private readonly pending_draft_patches = new Map<string, FollowDraftPatch>()

  active(): boolean {
    return this.enabled
  }

  latest(): FollowState | null {
    return this.state
  }

  enable(on: boolean): void {
    if (this.enabled === on) return
    this.enabled = on
    if (on) {
      this.unreturned = on_return(() => this.poll())
      this.poll()
      return
    }
    this.stop()
  }

  on_place(listener: PlaceListener): () => void {
    this.place_listeners.add(listener)
    return () => {
      this.place_listeners.delete(listener)
    }
  }

  on_reads(listener: ReadsListener): () => void {
    this.reads_listeners.add(listener)
    return () => {
      this.reads_listeners.delete(listener)
    }
  }

  on_draft(listener: DraftListener): () => void {
    this.draft_listeners.add(listener)
    return () => {
      this.draft_listeners.delete(listener)
    }
  }

  push_place(patch: Omit<FollowPlacePatch, 'kind' | 'writer'>): void {
    if (!this.enabled) return
    this.enqueue({ kind: 'place', ...patch, writer: this.writer })
  }

  push_read(patch: Omit<FollowReadPatch, 'kind' | 'writer'>): void {
    if (!this.enabled) return
    this.enqueue({ kind: 'read', ...patch, writer: this.writer })
  }

  push_draft(board: string, chat: string | null | undefined, text: string): void {
    if (!this.enabled) return
    const key = follow_draft_key(board, chat)
    const existing = this.draft_timers.get(key)
    if (existing !== undefined) {
      window.clearTimeout(existing)
      this.draft_timers.delete(key)
    }
    const patch: FollowDraftPatch = {
      kind: 'draft',
      board,
      ...(chat ? { chat } : {}),
      text,
      writer: this.writer,
    }
    if (text === '') {
      this.pending_draft_patches.delete(key)
      this.enqueue(patch)
      return
    }
    this.pending_draft_patches.set(key, patch)
    const id = window.setTimeout(() => {
      this.draft_timers.delete(key)
      const latest = this.pending_draft_patches.get(key)
      this.pending_draft_patches.delete(key)
      if (latest !== undefined && this.enabled) this.enqueue(latest)
    }, draft_debounce_ms)
    this.draft_timers.set(key, id)
  }

  private stop(): void {
    this.unreturned?.()
    this.unreturned = null
    window.clearTimeout(this.timer)
    this.flying?.abort()
    this.flying = null
    this.again = false
    for (const timer of this.draft_timers.values()) window.clearTimeout(timer)
    this.draft_timers.clear()
    this.pending_draft_patches.clear()
    this.queue.length = 0
  }

  private enqueue(patch: FollowPatch): void {
    // Coalesce back-to-back drafts for the same slot so rapid typing stays bounded.
    if (patch.kind === 'draft') {
      const key = follow_draft_key(patch.board, patch.chat)
      const index = this.queue.findIndex(
        (item) => item.kind === 'draft' && follow_draft_key(item.board, item.chat) === key,
      )
      if (index >= 0) this.queue.splice(index, 1)
    }
    if (this.queue.length >= queue_max) this.queue.shift()
    this.queue.push(patch)
    if (!this.sending) void this.drain()
  }

  private async drain(): Promise<void> {
    this.sending = true
    try {
      while (this.enabled && this.queue.length > 0) {
        const patch = this.queue.shift()!
        await this.post(patch)
      }
    } finally {
      this.sending = false
    }
  }

  private async post(patch: FollowPatch): Promise<void> {
    try {
      const response = await page_write(path_follow, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
        cache: 'no-store',
        signal: AbortSignal.timeout(request_timeout_ms),
      })
      if (!response.ok) return
      const data: unknown = await response.json()
      const state = (data as { state?: unknown } | null)?.state
      if (follow_state_valid(state)) this.ingest(state)
    } catch {
      // Transient network errors settle on the next interaction or poll.
    }
  }

  private poll(): void {
    if (!this.enabled) return
    if (this.flying !== null) {
      this.again = true
      this.flying.abort()
      return
    }
    const gone = (this.flying = new AbortController())
    const began_ms = performance.now()
    window.clearTimeout(this.timer)
    void this.fetch_once(gone.signal).then((news) => {
      if (this.flying === gone) this.flying = null
      if (!this.enabled) return
      const waited_ms = performance.now() - began_ms
      const pause_ms = this.again || news ? 0 : poll_retry_ms - waited_ms
      this.again = false
      this.timer = window.setTimeout(() => this.poll(), Math.max(poll_pause_ms, pause_ms))
    })
  }

  private async fetch_once(gone: AbortSignal): Promise<boolean> {
    if (window.document.hidden && this.since !== null) return false
    const query = this.since === null ? '' : `?since=${this.since}`
    const timeout = this.since === null ? request_timeout_ms : poll_timeout_ms
    const signal = signal_within(timeout, gone)
    try {
      const response = await fetch(`${path_follow}${query}`, {
        cache: 'no-store',
        signal,
      })
      if (!response.ok || !this.enabled) return false
      const payload: unknown = await response.json()
      if (!this.enabled) return false
      if (
        payload !== null &&
        typeof payload === 'object' &&
        (payload as { unchanged?: unknown }).unchanged === true &&
        typeof (payload as { version?: unknown }).version === 'number'
      ) {
        this.since = (payload as { version: number }).version
        return true
      }
      if (!follow_state_valid(payload)) return false
      this.ingest(payload)
      return true
    } catch {
      return false
    }
  }

  private ingest(next: FollowState): void {
    if (this.since !== null && next.version < this.since) return
    const initial = this.since === null
    this.since = next.version
    this.state = next

    for (const listener of this.reads_listeners) listener(next.reads)

    for (const [key, entry] of Object.entries(next.drafts)) {
      if (entry.seq <= (this.applied_draft_seq.get(key) ?? 0)) continue
      this.applied_draft_seq.set(key, entry.seq)
      if (entry.writer === this.writer) continue
      const { board, chat } = draft_key_split(key)
      for (const listener of this.draft_listeners) {
        listener({ board, chat, text: entry.text }, initial)
      }
    }

    if (next.place.seq > this.applied_place_seq) {
      this.applied_place_seq = next.place.seq
      if (next.place.writer !== this.writer) {
        for (const listener of this.place_listeners) listener(next.place, initial)
      }
    }
  }
}

export const follow_hub = new FollowHub()

// Re-renders subscribers (Home, board rail, open chat) whenever remote read marks merge locally.
const read_ticks = new Set<() => void>()

export function follow_reads_changed(): void {
  for (const listener of read_ticks) listener()
}

export function use_follow_reads_tick(): number {
  const [tick, tick_set] = useState(0)
  useEffect(() => {
    const bump = () => tick_set((count) => count + 1)
    read_ticks.add(bump)
    return () => {
      read_ticks.delete(bump)
    }
  }, [])
  return tick
}
