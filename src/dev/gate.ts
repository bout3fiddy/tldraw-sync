// The whole gate, run on GitHub's machines and read from here (.github/workflows/gate.yml).
//
//   bun run gate            push this branch, wait for its run, and say what failed
//   bun run gate <branch>   how the newest run of a branch stands, such as `bun run gate main`
//
// It exits 0 when every job passed, 1 when one failed and 2 when the run has not finished.
// The computer the agents share runs only the tests of what is being changed; everything
// else runs there, at once, without slowing it.

import { spawnSync } from 'node:child_process'
import { gate_report, type GateRun } from './gate_report'

const workflow = 'gate.yml'
const run_fields = 'databaseId,status,conclusion,url,headSha,headBranch,jobs'
const run_appears_ms_max = 90_000
const run_ends_ms_max = 60 * 60_000
const poll_ms = 10_000
const failed_log_lines_max = 60

function command(name: string, args: string[]): { ok: boolean; out: string } {
  const done = spawnSync(name, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const ok = done.status === 0
  return { ok, out: `${done.stdout ?? ''}${ok ? '' : (done.stderr ?? '')}` }
}

function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

function git(args: string[]): string {
  const done = command('git', args)
  if (!done.ok) stop(`git ${args.join(' ')} failed:\n${done.out}`)
  return done.out.trim()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function run_view(run_id: number): GateRun {
  const done = command('gh', ['run', 'view', String(run_id), '--json', run_fields])
  if (!done.ok) stop(`gh could not read run ${run_id}:\n${done.out}`)
  return JSON.parse(done.out) as GateRun
}

// The newest run of the gate for a commit or for a branch, or null when there is none yet.
function run_find(filter: string[]): GateRun | null {
  const args = ['run', 'list', '--workflow', workflow, '--limit', '1', '--json', 'databaseId']
  const done = command('gh', args.concat(filter))
  if (!done.ok) stop(`gh could not list runs:\n${done.out}`)
  const runs = JSON.parse(done.out) as { databaseId: number }[]
  const newest = runs[0]
  return newest === undefined ? null : run_view(newest.databaseId)
}

// The end of what each failed job printed: usually the failing tests and their errors.
function failed_logs_print(run: GateRun): void {
  for (const job of run.jobs) {
    if (job.conclusion !== 'failure') continue
    const path = `repos/{owner}/{repo}/actions/jobs/${job.databaseId}/logs`
    const done = command('gh', ['api', path])
    const lines = done.out.split('\n').filter((line) => !line.includes('[command]'))
    const failed_at = lines.map((line) => line.includes('##[error]')).lastIndexOf(true)
    const end = failed_at === -1 ? lines.length : failed_at + 1
    console.log(`\n--- ${job.name}: the last lines before it failed ---`)
    for (const line of lines.slice(Math.max(0, end - failed_log_lines_max), end)) {
      console.log(line.replace(/^\S+Z /, ''))
    }
    console.log(`All of it: gh run view --job ${job.databaseId} --log`)
  }
}

function branch_to_push(): string {
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch === 'HEAD') stop('No branch is checked out here. Make one, then run the gate.')
  if (branch === 'main') {
    stop('This is main. Work on a branch and gate that; `bun run gate main` says how main stands.')
  }
  const changed = git(['status', '--porcelain', '--untracked-files=no'])
  if (changed !== '') stop(`Commit first: the gate tests what is pushed. Not yet:\n${changed}`)
  return branch
}

async function run_await(sha: string): Promise<GateRun> {
  const started_ms = Date.now()
  let run = run_find(['--commit', sha])
  while (run === null) {
    if (Date.now() - started_ms > run_appears_ms_max) stop(`No gate run appeared for ${sha}.`)
    await sleep(poll_ms)
    run = run_find(['--commit', sha])
  }
  console.log(`Gate run: ${run.url}`)
  while (run.status !== 'completed') {
    if (Date.now() - started_ms > run_ends_ms_max) return run
    await sleep(poll_ms)
    run = run_view(run.databaseId)
  }
  return run
}

async function main(): Promise<void> {
  const branch_asked = process.argv[2]
  let run: GateRun | null
  if (branch_asked === undefined) {
    const branch = branch_to_push()
    const sha = git(['rev-parse', 'HEAD'])
    // A branch brought level with main was rewritten, so its push replaces what GitHub holds,
    // unless someone else pushed there since this checkout last looked. Never main: see above.
    const target = `HEAD:refs/heads/${branch}`
    const pushed = command('git', ['push', '--force-with-lease', 'origin', target])
    if (!pushed.ok) stop(`The push of ${branch} was refused:\n${pushed.out}`)
    run = await run_await(sha)
  } else {
    run = run_find(['--branch', branch_asked])
    if (run === null) stop(`No gate run for ${branch_asked} yet.`)
  }
  const report = gate_report(run)
  console.log(report.text)
  if (report.exit_code === 1) failed_logs_print(run)
  process.exit(report.exit_code)
}

await main()
