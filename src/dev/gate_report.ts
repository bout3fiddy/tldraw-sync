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
  // A run counts as passed only when GitHub says so and no job says otherwise.
  const jobs_passed = run.jobs.every((job) => job.conclusion === 'success')
  if (run.conclusion === 'success' && jobs_passed && run.jobs.length > 0) {
    return { exit_code: 0, text: `Gate passed for ${head}: ${run.url}\n${lines.join('\n')}` }
  }
  const failed_count = run.jobs.filter((job) => job.conclusion !== 'success').length
  const text = `Gate FAILED for ${head}, ${failed_count} of ${run.jobs.length} jobs: ${run.url}`
  return { exit_code: 1, text: `${text}\n${lines.join('\n')}` }
}
