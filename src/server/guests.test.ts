// Unit tests for board-scoped guest admission (Guests) and owner profile name storage.

import { afterAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guest_ttl_ms, invite_ttl_ms } from '../shared/multiplayer'
import { Guests, guests_total_max, invites_per_board_max, knocks_per_board_max } from './guests'
import { profile_name_read, profile_name_write } from './profile'

const board_a = '0123456789abcdef'
const board_b = 'fedcba9876543210'
const temp_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-guests-'))

afterAll(() => {
  fs.rmSync(temp_dir, { recursive: true })
})

test('1-time invite spends on knock, delivers token once on admit, and authenticates', () => {
  const guests = new Guests()
  const t0 = 1_000_000
  const invite = guests.invite_create(board_a, t0)
  expect(guests.invite_board(invite.code, t0)).toBe(board_a)

  expect(guests.knock(invite.code, 'Owner', ['Birch'], 'Maya', t0)).toBe('invalid_name')
  expect(guests.knock(invite.code, 'Birch', ['Birch'], 'Maya', t0)).toBe('invalid_name')
  expect(guests.invite_board(invite.code, t0)).toBe(board_a)

  const knock = guests.knock(invite.code, 'Sam', ['Birch'], 'Maya', t0)
  expect(typeof knock).toBe('object')
  if (typeof knock !== 'object') return

  expect(guests.invite_board(invite.code, t0)).toBeNull()
  expect(guests.knock(invite.code, 'Lee', ['Birch'], 'Maya', t0)).toBe('invalid_code')
  expect(guests.knock_poll(knock.id, '00'.repeat(32), t0)).toBeNull()
  expect(guests.knock_poll(knock.id, knock.secret, t0)).toEqual({ state: 'waiting' })

  expect(guests.admit(board_b, knock.id, t0 + 100)).toBe('missing')
  expect(typeof guests.admit(board_a, knock.id, t0 + 100)).toBe('object')

  const poll1 = guests.knock_poll(knock.id, knock.secret, t0 + 200)
  expect(poll1?.state).toBe('admitted')
  if (poll1?.state !== 'admitted') return

  expect(guests.knock_poll(knock.id, knock.secret, t0 + 201)).toBeNull()
  const session = guests.authenticate(poll1.token, t0 + 300)
  expect(session?.name).toBe('Sam')
  expect(session?.board).toBe(board_a)
  expect(guests.authenticate(poll1.token, t0 + 100 + guest_ttl_ms)).toBeNull()
})

test('invites expire, deny blocks knock, and kick/end_board fire revoke callbacks', () => {
  const guests = new Guests()
  const revoked: string[] = []
  guests.on_revoke((id) => revoked.push(id))

  const t0 = 5_000_000
  const old_invite = guests.invite_create(board_a, t0)
  expect(guests.invite_board(old_invite.code, t0 + invite_ttl_ms)).toBeNull()

  const inv1 = guests.invite_create(board_a, t0)
  const k1 = guests.knock(inv1.code, 'Sam', [], null, t0)
  if (typeof k1 !== 'object') throw new Error('expected knock')
  expect(guests.deny(board_a, k1.id)).toBe(true)
  expect(guests.knock_poll(k1.id, k1.secret, t0 + 10)).toEqual({ state: 'denied' })

  const inv2 = guests.invite_create(board_a, t0)
  const k2 = guests.knock(inv2.code, 'Alex', [], null, t0)
  if (typeof k2 !== 'object') throw new Error('expected knock')
  const g2 = guests.admit(board_a, k2.id, t0 + 20)
  if (typeof g2 !== 'object') throw new Error('expected admitted')
  const polled = guests.knock_poll(k2.id, k2.secret, t0 + 30)
  if (polled?.state !== 'admitted') throw new Error('expected token')

  expect(guests.kick(board_b, g2.id)).toBe(false)
  expect(guests.kick(board_a, g2.id)).toBe(true)
  expect(revoked).toEqual([g2.id])
  expect(guests.authenticate(polled.token, t0 + 40)).toBeNull()
})

test('enforces strict bounds on invites, knocks, and total admitted guests', () => {
  const guests = new Guests()
  const t0 = 9_000_000

  for (let i = 0; i < invites_per_board_max + 2; i += 1) {
    guests.invite_create(board_a, t0 + i)
  }
  expect(guests.invites_active(board_a, t0 + 10).length).toBe(invites_per_board_max)

  const knock_ids: string[] = []
  for (let i = 0; i < knocks_per_board_max; i += 1) {
    const inv = guests.invite_create(board_a, t0 + 20 + i)
    const k = guests.knock(inv.code, `Guest ${i}`, [], null, t0 + 20 + i)
    if (typeof k !== 'object') throw new Error('expected knock')
    knock_ids.push(k.id)
  }
  const extra_inv = guests.invite_create(board_a, t0 + 100)
  expect(guests.knock(extra_inv.code, 'Overflow', [], null, t0 + 100)).toBe('full')

  for (let i = 0; i < guests_total_max; i += 1) {
    expect(typeof guests.admit(board_a, knock_ids[i]!, t0 + 200 + i)).toBe('object')
  }
  const over_inv = guests.invite_create(board_b, t0 + 300)
  const over_k = guests.knock(over_inv.code, 'TooMany', [], null, t0 + 300)
  if (typeof over_k !== 'object') throw new Error('expected knock')
  expect(guests.admit(board_b, over_k.id, t0 + 301)).toBe('full')

  expect(guests.end_board(board_a)).toBe(guests_total_max)
  expect(guests.list(board_a, t0 + 400)).toEqual([])
})

describe('owner display name storage (profile.ts)', () => {
  test('writes atomically, reads back, clears when empty, and rejects unplain names', () => {
    const home = path.join(temp_dir, 'home-1')
    expect(profile_name_read(home)).toBeNull()
    expect(profile_name_write(home, '  Maya   Lin ')).toBe('Maya Lin')
    expect(profile_name_read(home)).toBe('Maya Lin')
    expect(profile_name_write(home, 'Bad\nName')).toBeNull()
    expect(profile_name_read(home)).toBe('Maya Lin')
    expect(profile_name_write(home, '   ')).toBe('')
    expect(profile_name_read(home)).toBeNull()
  })
})
