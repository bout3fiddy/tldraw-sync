// A simulated host agent: it reads the native scene and asks for edits, retries requests whose
// answers it may never have had, and checks what the board promises about them. Each request
// adds one shape carrying a number no other record has, so an edit applied twice shows.
//
//   Exactly once   A request the board has written is, on every retry, answered as the same
//                  revision with the same ids, or refused as too old to check. Never again.
//   No way back    A request refused as too old to check is never written later.

import type { NativeEdit, NativeOutcome, NativeSceneRead } from '../server/native_scene'
import { scene_request_parse } from '../server/native_scene_request'
import { assert } from '../shared/assert'
import type { Prng } from './prng'

export type AgentRequest = {
  readonly edit: NativeEdit
  readonly token: number

  // What the board has said of it so far: the revision it became, and the id it was given.
  sequence: number | null
  minted: string | null
  expired: boolean
}

export const agent_stats_zero = {
  agent_edits: 0,
  agent_retries: 0,
  agent_written: 0,
  agent_replayed: 0,
  agent_refused: 0,
  agent_unavailable: 0,
}
export type AgentStats = typeof agent_stats_zero

const requests_retried_max = 12
const token_first = 1000

export class SimulatedAgent {
  readonly requests: AgentRequest[] = []
  private made_count = 0

  constructor(private readonly prng: Prng, private readonly stats: AgentStats) {}

  // A new edit against the scene as read: always one new shape, sometimes with a move or a
  // removal of a record that was there, guarded by the hash that was read.
  create(read: NativeSceneRead): AgentRequest {
    this.made_count += 1
    const token = token_first + this.made_count
    const shapes = read.records.filter((record) => record.typeName === 'shape')
    const other = shapes[this.prng.below(shapes.length + 1)]
    const base_hash = other === undefined ? undefined : read.hashes[other.id]
    const roll = this.prng.below(100)
    const body = {
      adds: [shape_new(`shape:new-a${this.made_count}`, token, this.prng)],
      updates:
        other !== undefined && roll < 35
          ? [{ record: { ...other, y: this.prng.below(2000) }, base_hash }]
          : [],
      deletes: other !== undefined && roll >= 35 && roll < 50 ? [{ id: other.id, base_hash }] : [],
    }
    const parsed = scene_request_parse(JSON.parse(JSON.stringify(body)))
    assert(parsed.ok, 'the simulated agent asks only for valid edits')
    const edit: NativeEdit = {
      request_id: `request-${this.made_count.toString().padStart(8, '0')}`,
      base_sequence: read.base_sequence,
      request: parsed.request,
    }
    const request: AgentRequest = { edit, token, sequence: null, minted: null, expired: false }
    this.requests.push(request)

    if (this.requests.length > requests_retried_max) this.requests.shift()

    this.stats.agent_edits += 1
    return request
  }

  retry(): AgentRequest | null {
    const request = this.requests[this.prng.below(this.requests.length + 1)]

    if (request === undefined) return null

    this.stats.agent_retries += 1
    return request
  }

  // The board decided a request, first time or again. Returns the revision it stands as.
  decided(request: AgentRequest, outcome: NativeOutcome): number | null {
    const name = request.edit.request_id

    if (outcome.kind === 'unavailable') {
      this.stats.agent_unavailable += 1
      return null
    }

    assert(outcome.kind !== 'request_id_reused', `${name}: its own retry is not another edit`)
    assert(outcome.kind !== 'not_authorized' && outcome.kind !== 'rejected', `${name}: is valid`)

    if (outcome.kind === 'replay_expired') {
      request.expired = true
      return null
    }

    if (outcome.kind !== 'written' && outcome.kind !== 'replayed') {
      assert(request.sequence === null, `${name}: once written, a retry is that revision`)
      assert(!request.expired, `${name}: too old to check stays too old`)
      this.stats.agent_refused += 1
      return null
    }

    const minted = outcome.minted[0]?.id
    assert(minted !== undefined && outcome.minted.length === 1, `${name}: one shape, one id`)
    assert(!request.expired, `${name}: too old to check is never written`)

    if (request.sequence !== null) {
      assert(outcome.kind === 'replayed', `${name}: written once only`)
      assert(outcome.sequence === request.sequence, `${name}: a replay is the same revision`)
      assert(minted === request.minted, `${name}: a replay names the same id`)
    }

    request.sequence = outcome.sequence
    request.minted = minted
    this.stats[outcome.kind === 'written' ? 'agent_written' : 'agent_replayed'] += 1
    return outcome.sequence
  }
}

// Whichever record carries a token, the agent made it. Nothing else has that width.
export function shape_token(record: { typeName: string; props?: unknown }): number | null {
  if (record.typeName !== 'shape') return null

  const width = (record.props as { w?: unknown } | undefined)?.w
  return typeof width === 'number' && width > token_first ? width : null
}

function shape_new(id: string, token: number, prng: Prng) {
  return {
    id,
    typeName: 'shape',
    type: 'geo',
    x: prng.below(2000),
    y: prng.below(2000),
    rotation: 0,
    index: 'a1',
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      w: token, h: 100, geo: 'rectangle', color: 'black', labelColor: 'black', fill: 'none',
      dash: 'draw', size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle',
      growY: 0, url: '', scale: 1, flipX: false, flipY: false,
      richText: { type: 'doc', content: [] },
    },
  }
}
