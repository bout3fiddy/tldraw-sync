// The whole gate, run on GitHub's machines and read from here (.github/workflows/gate.yml).
//
//   bun run gate            push this branch, wait for its run, and say what failed
//   bun run gate <branch>   how the newest run of a branch stands, such as `bun run gate main`
//
// It exits 0 when every job passed, 1 when one failed and 2 when the run has not finished.
// The computer the agents share runs only the tests of what is being changed; everything
// else runs there, at once, without slowing it.

import { command, failed_logs_print, git, run_await, run_find, stop } from './gate_github'
import { gate_report, type GateRun } from './gate_report'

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
