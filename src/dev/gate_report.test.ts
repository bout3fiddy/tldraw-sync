import { expect, test } from 'bun:test'
import { failure_lines, gate_report, type GateJob, type GateRun } from './gate_report'

function job(name: string, conclusion: string | null, status = 'completed'): GateJob {
  const startedAt = '2026-12-10T18:00:00Z'
  const completedAt = status === 'completed' ? '2026-12-10T18:02:05Z' : undefined
  return { databaseId: 1, name, status, conclusion, startedAt, completedAt }
}

function run(status: string, conclusion: string | null, jobs: GateJob[]): GateRun {
  const headSha = '0123456789abcdef'
  return { databaseId: 7, status, conclusion, url: 'https://x/7', headSha, headBranch: 'b', jobs }
}

test('a run passes only when it and every job of it passed', () => {
  const passed = gate_report(run('completed', 'success', [job('unit', 'success')]))
  expect(passed.exit_code).toBe(0)
  expect(passed.text).toContain('Gate passed for b at 0123456')
  expect(passed.text).toContain('success   unit  2m5s')

  const mixed = [job('unit', 'success'), job('browser', 'failure')]
  expect(gate_report(run('completed', 'failure', mixed)).exit_code).toBe(1)
  expect(gate_report(run('completed', 'failure', mixed)).text).toContain('1 of 2 jobs')
  // GitHub's word alone is not taken: a job that did not pass fails the gate.
  expect(gate_report(run('completed', 'success', mixed)).exit_code).toBe(1)
  expect(gate_report(run('completed', 'success', [])).exit_code).toBe(1)
})

test('a job the workflow left out neither passes nor fails the run', () => {
  const branch = [job('unit', 'success'), job('browser, Mac WebKit', 'skipped')]
  expect(gate_report(run('completed', 'success', branch)).exit_code).toBe(0)
  const failed = [job('unit', 'failure'), job('browser, Mac WebKit', 'skipped')]
  expect(gate_report(run('completed', 'failure', failed)).text).toContain('1 of 1 jobs')
  expect(gate_report(run('completed', 'success', [job('unit', 'skipped')])).exit_code).toBe(1)
})

test('a run stopped or let go of is not a pass', () => {
  for (const conclusion of ['cancelled', 'timed_out', 'skipped', null]) {
    const report = gate_report(run('completed', conclusion, [job('unit', conclusion)]))
    expect(report.exit_code).toBe(1)
  }
})

test('a run not finished says so, and is neither pass nor failure', () => {
  const jobs = [job('unit', 'success'), job('browser', null, 'in_progress')]
  const report = gate_report(run('in_progress', null, jobs))
  expect(report.exit_code).toBe(2)
  expect(report.text).toContain('running   browser')
})

test('a failed job shows each failure with its own error, then the end of the log', () => {
  const filler = Array.from({ length: 100 }, (_, index) => `(pass) test ${index}`)
  const unit = [...filler, 'error: expected 1', '(fail) a unit test [5ms]', ...filler]
  const shown = failure_lines(unit)
  expect(shown).toContain('error: expected 1')
  expect(shown).toContain('(fail) a unit test [5ms]')
  expect(shown.length).toBeLessThanOrEqual(31 + 1 + 15)

  const heading = '  1) [webkit] › tests/a.e2e.ts:1:1 › a journey'
  const journey = [...filler, heading, 'Error: no', ...filler]
  expect(failure_lines(journey)).toContain('Error: no')
  // A log of failures without end is cut at six.
  const many = Array.from({ length: 50 }, (_, index) => `(fail) test ${index}`)
  expect(failure_lines(many).filter((line) => line === '').length).toBe(6)
})
