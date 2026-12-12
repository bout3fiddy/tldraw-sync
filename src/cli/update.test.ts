// `tldraw-sync update`, run whole: it asks for the latest release, runs the install line when a
// newer one is out, and keeps what became of it for the board. Here both are files of the test's
// own, the install line a script that records it ran, for the folder it was run for.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import package_json from '../../package.json'
import { update_record_read, version_latest, version_of_address } from './update'

const main = path.resolve(import.meta.dir, 'main.ts')

function run(root: string, latest: string, install: string, ...args: string[]) {
  fs.writeFileSync(path.join(root, 'latest'), latest)
  fs.writeFileSync(path.join(root, 'install.sh'), install)
  const ran = Bun.spawnSync([process.execPath, main, 'update', ...args], {
    env: {
      ...process.env,
      BOARD_DATA_DIR: path.join(root, 'data'),
      TLDRAW_SYNC_RELEASES_URL: `file://${path.join(root, 'latest')}`,
      TLDRAW_SYNC_INSTALL_URL: `file://${path.join(root, 'install.sh')}`,
      MARK: path.join(root, 'ran'),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return { code: ran.exitCode, out: ran.stdout.toString() }
}

function with_root(body: (root: string) => void | Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tldraw-sync-update-'))
  return Promise.resolve(body(root)).finally(() => fs.rmSync(root, { recursive: true }))
}

test('a release address names its version, and nothing else does', async () => {
  const base = 'https://github.com/bout3fiddy/tldraw-sync/releases'
  expect(version_of_address(`${base}/tag/v0.1.1`)).toBe('0.1.1')
  expect(version_of_address(`${base}/tag/0.2.0`)).toBe('0.2.0')
  expect(version_of_address(`${base}/tag/v0.1`)).toBeNull()
  expect(version_of_address(`${base}/tag/v0.1.1/../../evil`)).toBeNull()
  expect(version_of_address(`${base}`)).toBeNull()

  await with_root((root) => {
    fs.writeFileSync(path.join(root, 'latest'), 'v1.2.3\n')
    return version_latest(`file://${path.join(root, 'latest')}`).then((version) => {
      expect(version).toBe('1.2.3')
    })
  })
})

test.skipIf(!['darwin', 'linux'].includes(process.platform))(
  'update runs the install line once a newer release is out, and keeps what became of it',
  () =>
    with_root((root) => {
      const here = package_json.version
      const marks = 'echo "$TLDRAW_SYNC_HOME" > "$MARK"'

      // On the latest, it does nothing.
      const same = run(root, `v${here}`, marks)
      expect(same.code).toBe(0)
      expect(same.out).toContain(`On ${here}, the latest. Nothing to do.`)
      expect(fs.existsSync(path.join(root, 'ran'))).toBe(false)

      // Newer, it runs the install line for this copy's folder, and says where it is now.
      const newer = run(root, 'v9.9.9', marks)
      expect(newer.code).toBe(0)
      expect(newer.out).toContain(`Updating ${here} to 9.9.9`)
      expect(newer.out).toContain('On 9.9.9. Agents carry on.')
      expect(fs.readFileSync(path.join(root, 'ran'), 'utf8').trim()).toBe(
        path.resolve(import.meta.dir, '../..'),
      )
      const done = update_record_read(path.join(root, 'data'))
      expect(done).toMatchObject({ state: 'done', from: here, to: '9.9.9' })

      // An install that fails keeps its last words for Settings to show.
      const failing = 'echo "  ✗ The download stopped." >&2; exit 1'
      const failed = run(root, 'v9.9.9', failing, '--from-board')
      expect(failed.code).toBe(1)
      expect(failed.out).toBe('')
      const record = update_record_read(path.join(root, 'data'))
      expect(record).toMatchObject({ state: 'failed', from: here, to: '9.9.9' })
      expect(record?.words).toContain('The download stopped.')
    }),
)

test('a copy of the repository is updated with git, not by the install line', () => {
  const ran = Bun.spawnSync([process.execPath, main, 'update'], {
    env: { ...process.env, TLDRAW_SYNC_INSTALL_URL: undefined },
    stdout: 'pipe',
  })
  expect(ran.exitCode).toBe(1)
  expect(ran.stdout.toString()).toContain('git pull')
})

test('latest follows a renamed repository to the tag, without leaving the host', async () => {
  const calls: string[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      calls.push(path)
      const location =
        path === '/old/releases/latest' ? '/yink/releases/latest' :
        path === '/yink/releases/latest' ? '/yink/releases/tag/v1.0.1' :
        path === '/loop/releases/latest' ? path :
        path === '/bad/releases/latest' ? 'https://other.invalid/releases/tag/v9.9.9' :
        '/no-tag'
      return new Response(null, { status: 301, headers: { location } })
    },
  })
  try {
    const latest = (name: string) => version_latest(`${server.url}${name}/releases/latest`)
    expect(await latest('old')).toBe('1.0.1')
    expect(calls).toEqual(['/old/releases/latest', '/yink/releases/latest'])
    expect(await latest('yink')).toBe('1.0.1')
    expect(await latest('bad')).toBeNull()
    expect(await latest('unknown')).toBeNull()
    expect(await latest('loop')).toBeNull()
    expect(calls.filter((path) => path.startsWith('/loop'))).toHaveLength(4)
  } finally {
    server.stop(true)
  }
})

test('an empty installer cannot report a successful upgrade', () =>
  with_root((root) => {
    const ran = run(root, 'v9.9.9', '')
    expect(ran.code).toBe(1)
    expect(update_record_read(path.join(root, 'data'))?.state).toBe('failed')
  }))
