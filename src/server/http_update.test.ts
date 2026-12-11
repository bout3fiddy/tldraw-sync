// What Settings shows of updating, from the record of the last update and the latest release:
// an update out, one on its way, one done a moment ago, one that failed, or nothing.

import { expect, test } from 'bun:test'
import { version_here } from '../cli/update'
import { update_answer } from './http_update'

const now_ms = 1_800_000_000_000
const minute_ms = 60_000
const at = (minutes_ago: number) => now_ms - minutes_ago * minute_ms

test('Settings is told of a newer release, an update under way, done, failed, or none', () => {
  // Nothing kept: a newer release is out, or this is the latest.
  expect(update_answer(null, '9.9.9', null, now_ms)).toMatchObject({
    version: version_here,
    latest: '9.9.9',
    state: 'idle',
  })
  expect(update_answer(null, null, null, now_ms).latest).toBeNull()

  // Under way, it names where it goes; one never heard end of, after ten minutes, failed.
  const going = { state: 'updating', from: version_here, to: '9.9.9' } as const
  expect(update_answer({ ...going, at_ms: at(2) }, null, null, now_ms)).toMatchObject({
    state: 'updating',
    latest: '9.9.9',
  })
  expect(update_answer({ ...going, at_ms: at(11) }, '9.9.9', null, now_ms)).toMatchObject({
    state: 'failed',
    words: 'The update did not finish.',
  })

  // Done, the board that started after says so for an hour, from where it came.
  const done = { state: 'done', from: '0.0.1', to: version_here } as const
  expect(update_answer({ ...done, at_ms: at(5) }, version_here, null, now_ms)).toMatchObject({
    state: 'done',
    from: '0.0.1',
  })
  expect(update_answer({ ...done, at_ms: at(61) }, version_here, null, now_ms).state).toBe('idle')

  // Failed, it keeps the installer's words for a day; a copy that cannot update says why.
  const failed = { ...going, state: 'failed', words: 'The download stopped.' } as const
  expect(update_answer({ ...failed, at_ms: at(30) }, '9.9.9', null, now_ms)).toMatchObject({
    state: 'failed',
    words: 'The download stopped.',
  })
  expect(update_answer({ ...failed, at_ms: at(25 * 60) }, '9.9.9', null, now_ms).state).toBe('idle')
  expect(update_answer(null, '9.9.9', 'Update it with git pull.', now_ms).refused).toBe(
    'Update it with git pull.',
  )
})
