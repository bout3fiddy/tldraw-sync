// Updating the Mac from Settings: which version runs, whether a newer release is out, and the
// press that starts `tldraw-sync update` apart from the board, which it then stops and starts on
// the new version. What became of an update is kept beside the boards (cli/update.ts), so the
// board that starts after it can say "Updated", and a failure can be told.

import { assert } from '../shared/assert'
import {
  update_launch,
  update_record_read,
  update_record_write,
  update_refused,
  version_here,
  version_latest,
  version_valid,
  type UpdateRecord,
} from '../cli/update'
import { body_discard, json_error } from './http_body'
import { json_no_store } from './http_sessions'

export const update_path = '/api/update'

// GitHub is asked again a few times a day; a page asks as often as it is opened.
const latest_fresh_ms = 6 * 60 * 60 * 1000

// An update the board was told of but never heard end of, ended in no new board.
const updating_ms_max = 10 * 60 * 1000

// "Updated" is said for a while after, then This computer shows the version alone.
const done_shown_ms = 60 * 60 * 1000
const failed_shown_ms = 24 * 60 * 60 * 1000

export type UpdateState = 'idle' | 'updating' | 'done' | 'failed'
export type UpdateAnswer = {
  readonly version: string
  readonly latest: string | null
  readonly refused: string | null
  readonly state: UpdateState
  readonly from: string | null
  readonly words: string | null
}

type Latest = { version: string | null; at_ms: number }
let latest: Latest | null = null
let asking: Promise<void> | null = null

function latest_ask(now_ms: number): Promise<void> {
  assert(Number.isSafeInteger(now_ms), 'asked at a moment')
  asking ??= version_latest().then((version) => {
    assert(version === null || version_valid(version), 'a release has a version of three numbers')
    latest = { version: version ?? latest?.version ?? null, at_ms: now_ms }
    asking = null
  })
  return asking
}

// What Settings shows, from the record of the last update and the latest release known.
export function update_answer(
  record: UpdateRecord | null,
  known: string | null,
  refused: string | null,
  now_ms: number,
): UpdateAnswer {
  assert(known === null || version_valid(known), 'a release has a version of three numbers')
  const base = { version: version_here, latest: known, refused, from: null, words: null }
  const age_ms = record === null ? Infinity : now_ms - record.at_ms
  assert(record === null || version_valid(record.to), 'an update goes to a release')

  if (record?.state === 'updating' && age_ms < updating_ms_max) {
    return { ...base, latest: record.to, state: 'updating' }
  }

  if (record !== null && record.to === version_here && age_ms < done_shown_ms) {
    return { ...base, state: 'done', from: record.from }
  }

  const stuck = record?.state === 'updating'
  const failed = record?.state === 'failed' || stuck

  if (record !== null && failed && record.from === version_here && age_ms < failed_shown_ms) {
    const words = stuck
      ? 'The update did not finish.'
      : (record.words ?? 'The update did not finish.')
    return { ...base, state: 'failed', words }
  }

  return { ...base, state: 'idle' }
}

export async function update_route(request: Request, writer: boolean, who: string) {
  const now_ms = Date.now()
  assert(who.length > 0, 'the asker is named for the log')

  if (request.method === 'GET') {
    if (latest === null) await latest_ask(now_ms)
    else if (now_ms - latest.at_ms > latest_fresh_ms) void latest_ask(now_ms)

    const answer = update_answer(
      update_record_read(),
      latest?.version ?? null,
      update_refused(),
      now_ms,
    )
    return json_no_store(answer)
  }

  await body_discard(request)

  if (request.method !== 'POST') {
    return json_error(405, 'method_not_allowed', 'Use GET to read, and POST to update.')
  }

  if (!writer) return json_error(403, 'unpaired', 'Only a paired device updates the computer.')

  const refused = update_refused()

  if (refused !== null) return json_error(409, 'update_refused', refused)

  const now = update_answer(update_record_read(), latest?.version ?? null, null, now_ms)

  if (now.state === 'updating') return json_no_store(now)

  await latest_ask(now_ms)
  const to = latest?.version ?? null

  if (to === null) {
    return json_error(503, 'latest_unknown', 'The latest release did not answer. Try again.')
  }

  if (to === version_here) {
    return json_error(409, 'up_to_date', `On ${version_here}, the latest.`)
  }

  assert(version_valid(to) && to !== version_here, 'an update goes to another release')
  update_record_write({ state: 'updating', from: version_here, to, at_ms: now_ms })
  console.error(`update: ${version_here} to ${to}, asked by ${who}`)
  update_launch()
  return json_no_store(update_answer(update_record_read(), to, null, now_ms))
}
