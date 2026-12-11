// The `/api/follow` route: GET reads (or long-polls with `?since=<version>`) the one shared
// workspace state; POST applies one validated patch (place, read mark, or unsent draft).

import { assert } from '../shared/assert'
import { chat_wait_ms } from '../shared/constants'
import {
  follow_body_bytes_max,
  follow_patch_valid,
  path_follow,
  type FollowPatch,
} from '../shared/follow_state'
import type { BoardRegistry } from './board_registry'
import { body_discard, body_read, json_error } from './http_body'
import { json_no_store } from './http_sessions'

export async function follow_route(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  wait_ms = chat_wait_ms,
): Promise<Response> {
  assert(url.pathname === path_follow, 'only the follow route comes here')
  assert(wait_ms > 0, 'a held follow wait is bounded')

  if (request.method === 'GET') return follow_get(request, url, registry, wait_ms)

  if (request.method === 'POST') return follow_post(request, registry)

  await body_discard(request)
  return json_error(405, 'method_not_allowed', 'Use GET or POST for follow state.')
}

async function follow_get(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  wait_ms: number,
): Promise<Response> {
  const since = url.searchParams.get('since')
  assert(wait_ms > 0, 'follow wait has a positive timeout')

  if (since !== null && !/^\d{1,15}$/u.test(since)) {
    return json_error(400, 'invalid_since', 'Name a non-negative version number.')
  }

  const wanted = since === null ? null : Number(since)
  const current = registry.follow.read()

  if (wanted !== null && wanted === current.version) {
    await follow_wait(request, registry, wait_ms)
  }

  const latest = registry.follow.read()
  assert(latest.version >= current.version, 'follow state version never decreases')

  if (wanted !== null && wanted === latest.version) {
    return json_no_store({ version: latest.version, unchanged: true })
  }

  return json_no_store(latest)
}

async function follow_wait(
  request: Request,
  registry: BoardRegistry,
  wait_ms: number,
): Promise<void> {
  assert(wait_ms > 0, 'follow wait ends within a bound')
  if (request.signal.aborted) return
  let released = false
  await new Promise<void>((resolve) => {
    const done = () => {
      if (released) return
      released = true
      clearTimeout(timer)
      stop?.()
      request.signal.removeEventListener('abort', done)
      resolve()
    }
    const stop = registry.follow.watch(done)
    const timer = setTimeout(done, stop === null ? 0 : wait_ms)
    request.signal.addEventListener('abort', done, { once: true })
  })
  assert(released, 'follow wait always cleans up before returning')
}

function patch_board_exists(patch: FollowPatch, registry: BoardRegistry): boolean {
  assert(follow_patch_valid(patch), 'board check runs on a validated patch')
  const board = patch.board
  const exists = board === null || registry.find(board) !== null
  assert(board !== null || exists, 'null board names a non-board place')
  return exists
}

async function follow_post(request: Request, registry: BoardRegistry): Promise<Response> {
  const body = await body_read(request, follow_body_bytes_max)
  assert(follow_body_bytes_max > 0, 'follow post body is bounded')

  if (!body.ok) return body.response

  if (!follow_patch_valid(body.value)) {
    return json_error(400, 'invalid_follow', 'Send a valid follow update.')
  }

  if (!patch_board_exists(body.value, registry)) {
    return json_error(404, 'unknown_session', 'No board has that session id.')
  }

  const { state, changed } = registry.follow.apply(body.value)
  assert(state.version >= 0, 'applied follow state has a version')
  return json_no_store({ version: state.version, changed, state })
}
