// What a gate run came to, in words and as an exit code: 0 every job passed, 1 one failed or
// was stopped, 2 not finished. Kept apart from the asking so that it is tested without GitHub.

export type GateJob = {
  databaseId: number
  name: string
  status: string
  conclusion: string | null
  startedAt?: string
  completedAt?: string
}

export type GateRun = {
  databaseId: number
  status: string
  conclusion: string | null
  url: string
  headSha: string
  headBranch: string
  jobs: GateJob[]
}

export type GateReport = { exit_code: 0 | 1 | 2; text: string }

function job_seconds(job: GateJob): number | null {
  if (!job.startedAt || !job.completedAt) return null
  const seconds = (Date.parse(job.completedAt) - Date.parse(job.startedAt)) / 1000
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds) : null
}

function job_line(job: GateJob): string {
  const seconds = job_seconds(job)
  const took = seconds === null ? '' : `  ${Math.floor(seconds / 60)}m${seconds % 60}s`
  const word = job.status !== 'completed' ? 'running' : (job.conclusion ?? 'unknown')
  return `  ${word.padEnd(9)} ${job.name}${took}`
}

export function gate_report(run: GateRun): GateReport {
  const head = `${run.headBranch} at ${run.headSha.slice(0, 7)}`
  const lines = [...run.jobs].sort((a, b) => a.name.localeCompare(b.name)).map(job_line)
  if (run.status !== 'completed') {
    const text = `Gate still running for ${head}: ${run.url}\n${lines.join('\n')}`
    return { exit_code: 2, text }
  }
  // A run counts as passed only when GitHub says so and no job says otherwise. A job the
  // workflow left out, as it does the Mac's on a branch, was not asked and says nothing.
  const asked = run.jobs.filter((job) => job.conclusion !== 'skipped')
  const jobs_passed = asked.every((job) => job.conclusion === 'success')
  if (run.conclusion === 'success' && jobs_passed && asked.length > 0) {
    return { exit_code: 0, text: `Gate passed for ${head}: ${run.url}\n${lines.join('\n')}` }
  }
  const failed_count = asked.filter((job) => job.conclusion !== 'success').length
  const text = `Gate FAILED for ${head}, ${failed_count} of ${asked.length} jobs: ${run.url}`
  return { exit_code: 1, text: `${text}\n${lines.join('\n')}` }
}

const failures_shown_max = 6
const failure_lines_max = 30
const log_end_lines_max = 15

// What a failed job printed about each failure: a unit test's error stands before its
// "(fail)" line, a journey's after its numbered heading. Then the end of the log, for a job
// that failed some other way.
export function failure_lines(lines: string[]): string[] {
  const shown: string[] = []
  let failures_count = 0
  for (let index = 0; index < lines.length && failures_count < failures_shown_max; index += 1) {
    const line = lines[index] ?? ''
    const unit = line.startsWith('(fail)')
    const journey = /^\s+\d+\) \[/.test(line)
    if (!unit && !journey) continue
    failures_count += 1
    const from = unit ? Math.max(0, index - failure_lines_max) : index
    const to = unit ? index + 1 : Math.min(lines.length, index + failure_lines_max)
    shown.push(...lines.slice(from, to), '')
  }
  return shown.concat(lines.slice(-log_end_lines_max))
}
