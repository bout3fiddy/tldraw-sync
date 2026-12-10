import { expect, test } from 'bun:test'
import { gate_report, type GateJob, type GateRun } from './gate_report'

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
