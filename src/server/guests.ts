// Board-scoped guest passes, 1-time invites, and Knock-to-Admit state. Kept in memory (guests
// are session-bound, never written to devices.registry), with strict bounds on active invites,
// pending knocks, and admitted guests.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import {
  guest_name_clean,
  guest_ttl_ms,
  invite_ttl_ms,
  type GuestListed,
  type KnockListed,
} from '../shared/multiplayer'

export const invites_per_board_max = 2
export const knocks_per_board_max = 8
export const guests_total_max = 8

const code_pattern = /^[0-9a-f]{32}$/
const token_pattern = /^[0-9a-f]{64}$/
const id_pattern = /^[0-9a-f]{16}$/

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

export type GuestSession = {
  readonly id: string
  readonly board: string
  readonly name: string
  readonly admitted_ms: number
  readonly expires_ms: number
}

type Invite = {
  readonly code: string
  readonly digest: string
  readonly board: string
  readonly expires_ms: number
}

type Knock = {
  readonly id: string
  readonly board: string
  readonly name: string
  readonly secret_digest: string
  readonly knocked_ms: number
  readonly expires_ms: number
  state: 'waiting' | 'admitted' | 'denied'
  token_once: string | null
  guest_id: string | null
}

type ActiveGuest = GuestSession & { readonly digest: string }

export type KnockStarted = {
  readonly id: string
  readonly secret: string
  readonly board: string
  readonly name: string
}

export type KnockPoll =
  | { readonly state: 'waiting' }
  | { readonly state: 'denied' }
  | { readonly state: 'admitted'; readonly token: string; readonly guest: GuestSession }

export class Guests {
  private readonly invites = new Map<string, Invite>()
  private readonly knocks = new Map<string, Knock>()
  private readonly active = new Map<string, ActiveGuest>()
  private on_change_cb: (() => void) | null = null
  private on_revoke_cb: ((guest_id: string) => void) | null = null

  on_change(cb: () => void): () => void {
    assert(typeof cb === 'function', 'change listener is a function')
    this.on_change_cb = cb
    assert(this.on_change_cb === cb, 'change listener is registered')
    return () => {
      if (this.on_change_cb === cb) this.on_change_cb = null
    }
  }

  on_revoke(cb: (guest_id: string) => void): () => void {
    assert(typeof cb === 'function', 'revoke listener is a function')
    this.on_revoke_cb = cb
    assert(this.on_revoke_cb === cb, 'revoke listener is registered')
    return () => {
      if (this.on_revoke_cb === cb) this.on_revoke_cb = null
    }
  }

  sweep(now_ms: number): void {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'sweep takes a finite timestamp')
    let changed = false

    for (const [code, inv] of this.invites) {
      if (inv.expires_ms <= now_ms) {
        this.invites.delete(code)
        changed = true
      }
    }
    for (const [id, knock] of this.knocks) {
      if (knock.expires_ms <= now_ms) this.knocks.delete(id)
    }
    for (const [id, guest] of this.active) {
      if (guest.expires_ms <= now_ms) {
        this.active.delete(id)
        this.on_revoke_cb?.(id)
        changed = true
      }
    }

    assert(this.active.size <= guests_total_max, 'active guests stay bounded')
    if (changed) this.on_change_cb?.()
  }

  // Mint a 1-time 10-minute invite code bound to one specific board.
  invite_create(board: string, now_ms: number): { code: string; expires_ms: number } {
    assert(board_id_pattern.test(board), 'invite targets one valid board')
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'invite is minted at a time')
    this.sweep(now_ms)

    const mine = [...this.invites.values()].filter((inv) => inv.board === board)
    if (mine.length >= invites_per_board_max) this.invites.delete(mine[0]!.code)

    const code = randomBytes(16).toString('hex')
    const expires_ms = Math.floor(now_ms) + invite_ttl_ms
    this.invites.set(code, { code, digest: sha256(code), board, expires_ms })
    this.on_change_cb?.()
    return { code, expires_ms }
  }

  // Look up an unspent invite code to display the Knock screen (does not spend the code).
  invite_board(code: unknown, now_ms: number): string | null {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'invite lookup happens at a time')
    if (typeof code !== 'string' || !code_pattern.test(code)) return null
    this.sweep(now_ms)
    const found = this.invites.get(code)
    assert(found === undefined || found.expires_ms > now_ms, 'only fresh invites are returned')
    return found?.board ?? null
  }

  // Spend a 1-time invite code to open a Knock waiting for the owner's Admit tap.
  knock(
    code: unknown,
    raw_name: unknown,
    agent_names: readonly string[],
    owner_name: string | null,
    now_ms: number,
  ): KnockStarted | 'invalid_code' | 'invalid_name' | 'full' {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'knock happens at a time')
    this.sweep(now_ms)

    if (typeof code !== 'string' || !code_pattern.test(code)) return 'invalid_code'
    const invite = this.invites.get(code)
    if (invite === undefined) return 'invalid_code'

    const name = guest_name_clean(raw_name, agent_names, owner_name)
    if (name === null) return 'invalid_name'

    const waiting = [...this.knocks.values()].filter(
      (k) => k.board === invite.board && k.state === 'waiting',
    )
    if (waiting.length >= knocks_per_board_max) return 'full'

    // Spend the 1-time code now so a forwarded QR cannot open a second knock.
    this.invites.delete(code)
    const id = randomBytes(8).toString('hex')
    const secret = randomBytes(32).toString('hex')
    const at = Math.floor(now_ms)
    this.knocks.set(id, {
      id,
      board: invite.board,
      name,
      secret_digest: sha256(secret),
      knocked_ms: at,
      expires_ms: at + invite_ttl_ms,
      state: 'waiting',
      token_once: null,
      guest_id: null,
    })
    assert(this.knocks.has(id), 'knock is recorded')
    this.on_change_cb?.()
    return { id, secret, board: invite.board, name }
  }

  knocks_waiting(board: string, now_ms: number): KnockListed[] {
    assert(board_id_pattern.test(board), 'knocks are read for one board')
    this.sweep(now_ms)
    const list = [...this.knocks.values()]
      .filter((k) => k.board === board && k.state === 'waiting')
      .map(({ id, name, knocked_ms }) => ({ id, name, knocked_ms }))
    assert(list.length <= knocks_per_board_max, 'waiting knocks stay bounded')
    return list
  }

  // Guest polls its own knock using its one-time knock secret. On admission, the token is handed
  // out exactly once and then cleared from the knock entry.
  knock_poll(id: unknown, secret: unknown, now_ms: number): KnockPoll | null {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'poll happens at a time')
    if (typeof id !== 'string' || !id_pattern.test(id)) return null
    if (typeof secret !== 'string' || !token_pattern.test(secret)) return null
    this.sweep(now_ms)

    const knock = this.knocks.get(id)
    if (knock === undefined) return null
    const expected = Buffer.from(knock.secret_digest, 'hex')
    const actual = Buffer.from(sha256(secret), 'hex')
    if (!timingSafeEqual(expected, actual)) return null

    if (knock.state === 'waiting') return { state: 'waiting' }
    if (knock.state === 'denied') return { state: 'denied' }

    const token = knock.token_once
    const guest = knock.guest_id === null ? undefined : this.active.get(knock.guest_id)
    if (token === null || guest === undefined) return { state: 'denied' }

    knock.token_once = null
    this.knocks.delete(id)
    assert(token_pattern.test(token), 'admitted guest receives a 256-bit token')
    return { state: 'admitted', token, guest: session_public(guest) }
  }

  admit(board: string, knock_id: unknown, now_ms: number): GuestSession | 'missing' | 'full' {
    assert(board_id_pattern.test(board), 'admit scopes to one board')
    this.sweep(now_ms)
    if (typeof knock_id !== 'string' || !id_pattern.test(knock_id)) return 'missing'

    const knock = this.knocks.get(knock_id)
    if (knock === undefined || knock.board !== board || knock.state !== 'waiting') return 'missing'
    if (this.active.size >= guests_total_max) return 'full'

    const token = randomBytes(32).toString('hex')
    const digest = sha256(token)
    const id = sha256(`guest:${digest}`).slice(0, 16)
    const at = Math.floor(now_ms)
    const entry: ActiveGuest = {
      id,
      board,
      name: knock.name,
      admitted_ms: at,
      expires_ms: at + guest_ttl_ms,
      digest,
    }
    this.active.set(id, entry)
    knock.state = 'admitted'
    knock.token_once = token
    knock.guest_id = id
    assert(this.active.size <= guests_total_max, 'active guests fit the computer cap')
    this.on_change_cb?.()
    return session_public(entry)
  }

  deny(board: string, knock_id: unknown): boolean {
    assert(board_id_pattern.test(board), 'deny scopes to one board')
    if (typeof knock_id !== 'string' || !id_pattern.test(knock_id)) return false
    const knock = this.knocks.get(knock_id)
    if (knock === undefined || knock.board !== board || knock.state !== 'waiting') return false
    knock.state = 'denied'
    assert(knock.token_once === null, 'a denied knock holds no token')
    return true
  }

  // Constant-time token lookup across all active guest tokens.
  authenticate(token: string | null, now_ms: number): GuestSession | null {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'authentication checks expiry')
    if (token === null || !token_pattern.test(token)) return null
    this.sweep(now_ms)

    const wanted = Buffer.from(sha256(token), 'hex')
    let matched: ActiveGuest | null = null
    for (const guest of this.active.values()) {
      if (timingSafeEqual(Buffer.from(guest.digest, 'hex'), wanted)) matched = guest
    }
    assert(matched === null || matched.expires_ms > now_ms, 'expired guests never authenticate')
    return matched === null ? null : session_public(matched)
  }

  kick(board: string, guest_id: unknown): boolean {
    assert(board_id_pattern.test(board), 'kick scopes to one board')
    if (typeof guest_id !== 'string' || !id_pattern.test(guest_id)) return false
    const found = this.active.get(guest_id)
    if (found === undefined || found.board !== board) return false

    this.active.delete(guest_id)
    this.on_revoke_cb?.(guest_id)
    this.on_change_cb?.()
    assert(!this.active.has(guest_id), 'kicked guest is removed immediately')
    return true
  }

  // Close the room for a board: revokes every active guest, pending knock, and open invite.
  end_board(board: string): number {
    assert(board_id_pattern.test(board), 'closing a room names one board')
    for (const [code, inv] of this.invites) if (inv.board === board) this.invites.delete(code)
    for (const [id, knock] of this.knocks) if (knock.board === board) this.knocks.delete(id)

    let removed = 0
    for (const [id, guest] of [...this.active.entries()]) {
      if (guest.board !== board) continue
      this.active.delete(id)
      this.on_revoke_cb?.(id)
      removed += 1
    }
    assert(removed >= 0, 'removed count is non-negative')
    this.on_change_cb?.()
    return removed
  }

  list(board: string, now_ms: number): GuestListed[] {
    assert(board_id_pattern.test(board), 'listing guests names one board')
    this.sweep(now_ms)
    const listed = [...this.active.values()]
      .filter((guest) => guest.board === board)
      .map(session_public)
    assert(listed.length <= guests_total_max, 'listed guests are bounded')
    return listed
  }

  invites_active(board: string, now_ms: number): { code: string; expires_ms: number }[] {
    assert(board_id_pattern.test(board), 'listing invites names one board')
    this.sweep(now_ms)
    const listed = [...this.invites.values()]
      .filter((inv) => inv.board === board)
      .map(({ code, expires_ms }) => ({ code, expires_ms }))
    assert(listed.length <= invites_per_board_max, 'active invites per board stay bounded')
    return listed
  }

  admitted_digests(now_ms: number): { tokens: string[]; codes: [string, number][] } {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'admission digests are checked at a time')
    this.sweep(now_ms)
    const tokens = [...this.active.values()].map((guest) => guest.digest)
    const codes: [string, number][] = [...this.invites.values()].map((inv) => [
      inv.digest,
      inv.expires_ms,
    ])
    assert(tokens.length <= guests_total_max, 'guest digests are bounded')
    return { tokens, codes }
  }
}

function session_public(guest: ActiveGuest): GuestSession {
  const { id, board, name, admitted_ms, expires_ms } = guest
  assert(id_pattern.test(id) && board_id_pattern.test(board), 'guest session is well formed')
  return { id, board, name, admitted_ms, expires_ms }
}
