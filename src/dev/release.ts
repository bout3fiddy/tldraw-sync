// A numbered release, made at the person's word and never on its own:
//
//   bun run release patch|minor|major     the next number: fixes, new things, or a change
//                                         that an install must follow
//   bun run release 2.4.0                 that number, which must be newer
//   bun run release minor --dry-run       what it would be and say, and nothing done
//   bun run release patch --urgent        a fix that cannot wait for tomorrow
//
// One release a day: a second within a day of the last is refused unless it is urgent.
//
// It works in a checkout of its own at main as GitHub has it, so nothing here is touched:
// it puts the number in package.json, pushes that to main, waits for the whole gate to pass
// on it, and only then pushes the tag v<number>, with the notes, which GitHub builds and
// publishes (.github/workflows/release.yml refuses a commit the gate did not pass). A number
// already on main without its tag, from a release the gate stopped, is taken up again.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { command, failed_logs_print, git, run_await, stop } from './gate_github'
import { gate_report } from './gate_report'
import { release_notes, release_too_soon, version_next } from './release_plan'

const published_ms_max = 15 * 60_000
const poll_ms = 20_000

type Plan = { version: string; bump: boolean; notes: string }
type Flags = { dry_run: boolean; urgent: boolean }

function git_in(tree: string, args: string[]): string {
  return git(['-C', tree].concat(args))
}

function tag_exists(version: string): boolean {
  return git(['ls-remote', '--tags', 'origin', `refs/tags/v${version}`]) !== ''
}

function version_read(tree: string): string {
  const manifest = JSON.parse(fs.readFileSync(path.join(tree, 'package.json'), 'utf8'))
  if (typeof manifest.version !== 'string') stop('package.json has no version.')
  return manifest.version
}

function plan_make(tree: string, asked: string, urgent: boolean): Plan {
  const current = version_read(tree)
  const last = command('git', ['-C', tree, 'describe', '--tags', '--abbrev=0', '--match', 'v*'])
  const range = last.ok ? `${last.out.trim()}..HEAD` : 'HEAD'
  const subjects = git_in(tree, ['log', '--format=%s', range]).split('\n').filter(Boolean)
  if (subjects.length === 0) stop(`Nothing to release: main is at ${last.out.trim()}.`)
  const notes = release_notes(subjects)
  const last_s = last.ok ? Number(git_in(tree, ['log', '-1', '--format=%ct', last.out.trim()])) : 0
  if (!urgent && release_too_soon(last.ok ? last_s * 1000 : null, Date.now())) {
    stop(`${last.out.trim()} was released less than a day ago. Only a fix that cannot wait goes
out sooner: say --urgent.`)
  }
  if (!tag_exists(current)) return { version: current, bump: false, notes }
  const version = version_next(current, asked)
  if (version === null) {
    stop(`"${asked}" is not patch, minor, major or a number newer than ${current}.`)
  }
  if (tag_exists(version)) stop(`v${version} is released already.`)
  return { version, bump: true, notes }
}

// The number goes to main as a commit of its own, which the gate then tests as any other.
function bump_push(tree: string, plan: Plan): void {
  const file = path.join(tree, 'package.json')
  const text = fs.readFileSync(file, 'utf8')
  const bumped = text.replace(/"version": "[^"]*"/, `"version": "${plan.version}"`)
  if (bumped === text) stop('package.json kept its version: nothing was written.')
  fs.writeFileSync(file, bumped)
  git_in(tree, ['commit', '--quiet', '-am', `Release ${plan.version}.\n\n${plan.notes}`])
  const pushed = command('git', ['-C', tree, 'push', 'origin', 'HEAD:refs/heads/main'])
  if (!pushed.ok) stop(`Main moved meanwhile: nothing was released. Run it again.\n${pushed.out}`)
}

async function published_await(version: string): Promise<boolean> {
  const started_ms = Date.now()
  while (Date.now() - started_ms < published_ms_max) {
    const view = command('gh', ['release', 'view', `v${version}`, '--json', 'url', '-q', '.url'])
    if (view.ok) {
      console.log(`Released ${version}: ${view.out.trim()}`)
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, poll_ms))
  }
  return false
}

async function release(tree: string, asked: string, flags: Flags): Promise<number> {
  git(['fetch', '--quiet', '--tags', 'origin', 'main'])
  git(['worktree', 'add', '--quiet', '--detach', tree, 'origin/main'])
  const plan = plan_make(tree, asked, flags.urgent)
  console.log(`Releasing ${plan.version}${plan.bump ? '' : ', already on main without its tag'}:`)
  console.log(plan.notes)
  if (flags.dry_run) return 0
  if (plan.bump) bump_push(tree, plan)
  const sha = git_in(tree, ['rev-parse', 'HEAD'])
  const run = await run_await(sha)
  const report = gate_report(run)
  console.log(report.text)
  if (report.exit_code !== 0) {
    if (report.exit_code === 1) failed_logs_print(run)
    console.error(`Not released: the gate did not pass on ${sha.slice(0, 7)}. Fix main, then`)
    console.error('run this again: it takes the number up where it stopped.')
    return 1
  }
  const tag = `v${plan.version}`
  git_in(tree, ['tag', '--annotate', tag, '--message', plan.notes, sha])
  const pushed = command('git', ['-C', tree, 'push', 'origin', `refs/tags/${tag}`])
  if (!pushed.ok) stop(`The tag ${tag} was refused:\n${pushed.out}`)
  if (await published_await(plan.version)) return 0
  console.error(`${tag} is pushed, but no release showed in ${published_ms_max / 60_000} min.`)
  console.error('See what stopped it: gh run list --workflow release.yml')
  return 1
}

async function main(): Promise<void> {
  const asked = process.argv[2]
  if (asked === undefined) stop('Say which: bun run release patch|minor|major|<number>')
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'tldraw-sync-release-'))
  // Its own checkout goes however this ends, a refusal included.
  process.once('exit', () => {
    command('git', ['worktree', 'remove', '--force', path.join(tree, 'main')])
    fs.rmSync(tree, { recursive: true, force: true })
  })
  const rest = process.argv.slice(3)
  const flags = { dry_run: rest.includes('--dry-run'), urgent: rest.includes('--urgent') }
  process.exit(await release(path.join(tree, 'main'), asked, flags))
}

await main()
