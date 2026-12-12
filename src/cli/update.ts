// Updating an install to the latest release: what the newest one is, whether this copy can be
// updated in place, and the update itself, which runs the install line again. The installer keeps
// the boards and every answer given before, stops the board, replaces its code and starts it, so
// one update brings the command and the board together. A board pressed to update starts this
// same command on its own, outside the board, as the board stops under it.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import package_json from '../../package.json'
import { assert } from '../shared/assert'
import { cli_entry, data_directory, repo_root } from './board_process'

const releases_latest = 'https://github.com/bout3fiddy/yink/releases/latest'
const install_line = 'https://yink.app/install'
const latest_timeout_ms = 15_000
const version_pattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
const record_file = 'update.json'
const record_bytes_max = 4096

// The words a failure keeps are a line or two of the installer's last output.
const words_chars_max = 400

// Where to ask for the latest release and the install line: a test gives its own.
const releases_url = () => process.env.TLDRAW_SYNC_RELEASES_URL ?? releases_latest
const install_url = () => process.env.TLDRAW_SYNC_INSTALL_URL ?? install_line

export const version_here: string = package_json.version
assert(version_pattern.test(version_here), 'this copy has a version of three numbers')

export function version_valid(version: string): boolean {
  return version_pattern.test(version)
}

// The version a release's address names: …/releases/tag/v0.1.1 is 0.1.1.
export function version_of_address(address: string): string | null {
  const tag = /\/tag\/v?([^/?#]+)$/.exec(address)?.[1] ?? null
  return tag !== null && version_valid(tag) ? tag : null
}

// The newest release, from where GitHub sends its latest; null when it cannot be told. A file
// address holds the version itself, as a test's does.
export async function version_latest(url = releases_url()): Promise<string | null> {
  try {
    if (url.startsWith('file://')) {
      const said = fs.readFileSync(new URL(url), 'utf8').trim().replace(/^v/, '')
      return version_valid(said) ? said : null
    }

    const signal = AbortSignal.timeout(latest_timeout_ms)
    // A GitHub rename can insert a redirect to the new repository before the tag.
    let at = new URL(url)
    for (let hop = 0; hop < 4; hop++) {
      const answer = await fetch(at, { method: 'HEAD', redirect: 'manual', signal })
      const sent = answer.headers.get('location')
      if (sent === null || ![301, 302, 303, 307, 308].includes(answer.status)) return null
      const next = new URL(sent, at)
      if (next.origin !== at.origin || next.username || next.password) return null
      const version = version_of_address(next.href)
      if (version !== null) return version
      if (!next.pathname.endsWith('/releases/latest')) return null
      at = next
    }
    return null
  } catch {
    return null
  }
}

// Why this copy cannot update itself in place, or null when it can. A copy from the repository
// is updated with git, and one in Docker from the computer it runs on.
export function update_refused(): string | null {
  if (process.env.TLDRAW_SYNC_INSTALL_URL !== undefined) return null

  if (fs.existsSync('/.dockerenv')) {
    return `This board runs in Docker. Update it on the computer: curl -fsSL ${install_line} | sh`
  }

  if (fs.existsSync(path.join(repo_root, '.git'))) {
    return 'This is a copy of the repository. Update it with git pull, then restart the board.'
  }

  return null
}

// What became of the last update, kept beside the boards so the board that starts after it can
// say so, and a failure can be told.
export type UpdateRecord = {
  readonly state: 'updating' | 'failed' | 'done'
  readonly from: string
  readonly to: string
  readonly at_ms: number
  readonly words?: string
}

export function update_record_read(directory = data_directory()): UpdateRecord | null {
  try {
    const file = path.join(directory, record_file)
    const stat = fs.statSync(file, { throwIfNoEntry: false })

    if (stat === undefined || !stat.isFile() || stat.size > record_bytes_max) return null

    const value = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<UpdateRecord>
    const states = ['updating', 'failed', 'done']
    const whole =
      states.includes(value.state as string) &&
      typeof value.from === 'string' &&
      typeof value.to === 'string' &&
      Number.isSafeInteger(value.at_ms) &&
      (value.words === undefined || typeof value.words === 'string')
    return whole ? (value as UpdateRecord) : null
  } catch {
    return null
  }
}

export function update_record_write(record: UpdateRecord, directory = data_directory()): void {
  assert(record.words === undefined || record.words.length <= words_chars_max, 'words are short')
  fs.mkdirSync(directory, { recursive: true })
  const file = path.join(directory, record_file)
  fs.writeFileSync(`${file}.partial`, JSON.stringify(record))
  fs.renameSync(`${file}.partial`, file)
}

// `yink update`: the install line again, its rows on this terminal, when a newer release
// is out. With --from-board it was started by the board's Settings: it says nothing and keeps
// what became of it for the board that starts after.
export async function update_main(rest: readonly string[]): Promise<number> {
  const quiet = rest.includes('--from-board')
  const say = (line: string) => {
    if (!quiet) console.log(line)
  }
  const refused = update_refused()

  if (refused !== null) {
    say(refused)
    return 1
  }

  const latest = await version_latest()

  if (latest === null) {
    say('The latest release did not answer. Check the internet connection, then run this again.')
    return 1
  }

  if (latest === version_here) {
    say(`On ${version_here}, the latest. Nothing to do.`)
    return 0
  }

  say(`Updating ${version_here} to ${latest}`)
  const record = { from: version_here, to: latest }
  const directory = data_directory()
  update_record_write({ ...record, state: 'updating', at_ms: Date.now() }, directory)
  const ran = await install_run(quiet)

  if (ran.code !== 0) {
    const words = ran.tail.slice(-words_chars_max) || 'The install line did not finish.'
    update_record_write({ ...record, state: 'failed', at_ms: Date.now(), words }, directory)
    say(`Not updated: still on ${version_here}.`)
    return 1
  }

  update_record_write({ ...record, state: 'done', at_ms: Date.now() }, directory)
  say(`On ${latest}. Agents carry on.`)
  return 0
}

// The install line, fetched and given to sh, for this copy's folder. Its own questions are
// skipped where an answer is kept, as they always are on an update.
async function install_run(quiet: boolean): Promise<{ code: number; tail: string }> {
  // A failed curl piped into an empty sh reports success. Run only a complete download.
  const fetch_script = `script=$(curl -fsSL ${shell_word(install_url())})`
  const line = `${fetch_script} && [ -n "$script" ] && printf '%s\\n' "$script" | sh`
  const env = { ...process.env, YINK_HOME: repo_root, TLDRAW_SYNC_HOME: repo_root }
  const child = spawn('/bin/sh', ['-c', line], {
    env,
    stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  })
  let tail = ''
  const keep = (chunk: Buffer) => {
    tail = (tail + chunk.toString('utf8')).slice(-4 * words_chars_max)
  }
  child.stdout?.on('data', keep)
  child.stderr?.on('data', keep)
  const code = await new Promise<number>((resolve) => {
    child.on('exit', (exit) => resolve(exit ?? 1))
    child.on('error', () => resolve(1))
  })
  // Only its plain last lines: no colour, no redrawn rows.
  const plain = tail.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '\n')
  const lines = plain
    .split('\n')
    .map((one) => one.trim())
    .filter(Boolean)
  return { code, tail: lines.slice(-2).join(' ') }
}

function shell_word(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`
}

// Starts the update from the board, apart from it, so the board stopping under it does not stop
// it: on Linux in a systemd scope of its own, as the board's service would take any child with
// it; on a Mac in a session of its own, which launchd leaves when it stops the board.
const carried_pattern =
  /^(PATH|HOME|BOARD_DATA_DIR|YINK_[A-Z_]+|TLDRAW_SYNC_[A-Z_]+|TLDRAW_LICENSE[A-Z_]*)$/

export function update_launch(): void {
  const argv = [process.execPath, cli_entry, 'update', '--from-board']
  const scoped = process.platform === 'linux' && fs.existsSync('/run/systemd/system')

  if (!scoped) {
    apart(argv, () => {})
    return
  }

  // Where systemd will not start a scope for this user, the update starts as on a Mac.
  // A unit is started with systemd's environment, not the board's: what the update reads of
  // the board's is carried over.
  const carried = Object.entries(process.env)
    .filter(([name, value]) => value !== undefined && carried_pattern.test(name))
    .map(([name, value]) => `--setenv=${name}=${value}`)
  const unit = ['systemd-run', '--user', '--quiet', '--collect', ...carried, '--', ...argv]
  apart(unit, () => apart(argv, () => {}))
}

function apart(argv: readonly string[], failed: () => void): void {
  assert(argv.length > 0, 'a program is named')
  const child = spawn(argv[0]!, argv.slice(1), {
    cwd: repo_root,
    detached: true,
    stdio: 'ignore',
    env: process.env,
  })
  child.on('error', failed)
  child.on('exit', (code) => {
    if (code !== 0) failed()
  })
  child.unref()
}
