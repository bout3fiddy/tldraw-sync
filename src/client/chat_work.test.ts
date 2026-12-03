import { expect, test } from 'bun:test'
import { work_quiet_ms, work_silence, work_summary } from './chat_work'

const steps = [
  { at_ms: 1_000, text: 'Reading the composer' },
  { at_ms: 61_000, text: 'Running the browser tests' },
]

test('silence is counted only once the newest step is old', () => {
  expect(work_silence([], 10 * work_quiet_ms)).toBeNull()
  expect(work_silence(steps, 61_000 + work_quiet_ms - 1)).toBeNull()
  expect(work_silence(steps, 61_000 + work_quiet_ms)).toBe(2)
  expect(work_silence(steps, 61_000 + 6 * 60_000 + 10_000)).toBe(6)
})

test('finished work folds to how many steps it took and how long', () => {
  expect(work_summary(steps.slice(0, 1), 31_000)).toBe('1 step · under a minute')
  expect(work_summary(steps, 1_000 + 17 * 60_000)).toBe('2 steps · 17 min')
  expect(work_summary(steps, 0)).toBe('2 steps · under a minute')
})
