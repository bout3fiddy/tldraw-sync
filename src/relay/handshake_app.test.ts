// The handshake server's copy of the app: fetched once for the build a Mac names, taken only if its
// files are the ones the name says, kept, and served as the board serves it, with our key on the
// page.

import { afterEach, expect, test } from 'bun:test'
import { app_files, app_id, app_pack_encode } from '../shared/app_pack'
import { license_ours } from '../shared/canvas_license_key'
import { app_file, app_pack, app_page, app_said, build_unknown, type AppEnv } from './handshake_app'

const real_fetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real_fetch
})

let builds = 0

// A build of its own for each test: the handshake server holds builds by id across every handshake
// server it runs.
async function build() {
  builds += 1
  const files = app_files(
    new Map(
      [
        ['/index.html', `<!doctype html><html lang="en"><body>build ${builds}</body></html>`],
        ['/assets/index-a1.js', `console.log(${builds})`],
        ['/icon.svg', '<svg/>'],
      ].map(([path, text]) => [path!, { bytes: new TextEncoder().encode(text) }]),
    ),
  )
  return { files, id: await app_id(files), pack: app_pack_encode(files) }
}

function env_with(store = new Map<string, ArrayBuffer>()): AppEnv & { kept: typeof store } {
  return {
    kept: store,
    APP_RELEASES: 'https://releases.example/download/app/',
    APPS: {
      get: async (key) => store.get(key) ?? null,
      put: async (key, value) => void store.set(key, value),
    },
  }
}

function published(packs: Record<string, Uint8Array | number>): string[] {
  const asked: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    asked.push(url)
    const found = packs[url.split('/').pop()!]
    if (typeof found === 'number') return new Response('no', { status: found })
    if (found === undefined) return new Response('', { status: 404 })
    return new Response(found as Uint8Array<ArrayBuffer>)
  }) as typeof fetch
  return asked
}

test('a build is fetched once, by the name it is published under, and kept', async () => {
  const { id, pack } = await build()
  const asked = published({ [`app-${id}.pack`]: pack })
  const env = env_with()
  const first = await app_pack(env, id, 0)
  expect([...first!.keys()].sort()).toEqual(['/assets/index-a1.js', '/icon.svg', '/index.html'])
  expect(asked).toEqual([`https://releases.example/download/app/app-${id}.pack`])
  expect(env.kept.has(`app:${id}`)).toBe(true)

  await app_pack(env, id, 1000)
  expect(asked.length).toBe(1)
})

test('a handshake server that held no build reads the copy kept before fetching it', async () => {
  const { id, pack } = await build()
  const asked = published({})
  const env = env_with(new Map([[`app:${id}`, pack.slice().buffer]]))
  expect((await app_pack(env, id, 0))?.has('/index.html')).toBe(true)
  expect(asked).toEqual([])
})

// Whoever could publish under the name, the files must be the ones the id names: a pack of other
// files, a Mac's own or anyone's, is no build of ours.
test('a pack whose files are not the ones its name says is not taken', async () => {
  const ours = await build()
  const theirs = await build()
  published({ [`app-${ours.id}.pack`]: theirs.pack })
  const env = env_with()
  expect(await app_pack(env, ours.id, 0)).toBeNull()
  expect(env.kept.size).toBe(0)
})

test('a build never published is unknown, and asked for again a minute on', async () => {
  const { id, pack } = await build()
  const asked = published({})
  const env = env_with()
  expect(await app_pack(env, id, 0)).toBeNull()
  expect(await app_pack(env, id, 30_000)).toBeNull()
  expect(asked.length).toBe(1)
  published({ [`app-${id}.pack`]: pack })
  expect(await app_pack(env, id, 61_000)).not.toBeNull()
})

test('a store that cannot answer is no answer: the next visit asks again', async () => {
  const { id, pack } = await build()
  published({ [`app-${id}.pack`]: 500 })
  const env = env_with()
  await expect(app_pack(env, id, 0)).rejects.toThrow()
  await Bun.sleep(1)
  published({ [`app-${id}.pack`]: pack })
  expect(await app_pack(env, id, 1)).not.toBeNull()
})

test('the page is the build\'s own, marked as the board marks it, with our key', async () => {
  const { id, pack } = await build()
  published({ [`app-${id}.pack`]: pack })
  const held = (await app_pack(env_with(), id, 0))!
  const generation = `n1-${'b'.repeat(32)}`
  const cookie = `__Host-tldraw-sync-device=${'c'.repeat(64)}; Path=/; Secure; HttpOnly`
  const page = app_page(held, { id, generation }, cookie, false)
  const html = await page.text()
  expect(html).toContain(`data-canvas-license="${license_ours}"`)
  expect(html).toContain(`data-board-generation="${generation}"`)
  expect(html).toContain(`build ${builds}`)
  expect(page.headers.get('set-cookie')).toBe(cookie)
  expect(page.headers.get('cache-control')).toBe('no-store')
  expect(page.headers.get('x-frame-options')).toBe('DENY')

  const script = app_file(held, '/assets/index-a1.js', false)
  expect(script.headers.get('content-type')).toBe('text/javascript;charset=utf-8')
  expect(script.headers.get('cache-control')).toContain('immutable')
  expect(script.headers.get('x-content-type-options')).toBe('nosniff')
  expect(app_file(held, '/icon.svg', false).headers.get('cache-control')).toBe('no-cache')
  expect(app_file(held, '/index.html', false).status).toBe(404)
  expect(app_file(held, '/elsewhere.js', false).status).toBe(404)
  expect(await app_file(held, '/icon.svg', true).text()).toBe('')
  expect(build_unknown).toContain('never published')
})

// A handshake server that slept reads the build its Mac named from the Mac's connection: only a
// build plainly named, and only when the connections it has agree.
test('a handshake server woken from sleep knows the build its Mac named, or knows none', () => {
  const app = { id: 'a'.repeat(64), generation: `n1-${'b'.repeat(32)}` }
  expect(app_said([app])).toEqual(app)
  expect(app_said([app, null])).toEqual(app)
  expect(app_said([app, { ...app }])).toEqual(app)
  expect(app_said([app, { id: 'c'.repeat(64), generation: null }])).toBeNull()
  expect(app_said([null])).toBeNull()
  expect(app_said([{ id: '../x', generation: null }])).toBeNull()
  expect(app_said([{ id: 'a'.repeat(64), generation: '"><script>' }])).toBeNull()
  expect(app_said([])).toBeNull()
})

// Found in review: a handshake server's Mac could name build after build, and the copy of the
// handshake server that serves many handshake servers loaded each at once, fetched each it did not
// know, and let go of the builds other handshake servers were using to hold names of nothing.
test('a handshake server loads few builds at once, and asks little for names of none', async () => {
  const asked = published({})
  let reading = 0
  let reading_most = 0
  const env = env_with()
  const store = env.APPS
  const slow: AppEnv = {
    ...env,
    APPS: {
      ...store,
      get: async (key, options) => {
        reading += 1
        reading_most = Math.max(reading_most, reading)
        await Bun.sleep(20)
        reading -= 1
        return store.get(key, options)
      },
    },
  }
  const names = Array.from({ length: 24 }, (_, n) => n.toString(16).padStart(64, '7'))
  const settled = await Promise.allSettled(names.map((id) => app_pack(slow, id, 0)))
  expect(reading_most).toBeLessThanOrEqual(2)
  expect(settled.filter((s) => s.status === 'rejected').length).toBeGreaterThan(0)

  for (let n = 0; n < 200; n++) {
    await app_pack(env, n.toString(16).padStart(64, '6'), 120_000).catch(() => null)
  }
  expect(asked.length).toBeLessThanOrEqual(22)
})

test('names of nothing take no place from builds a handshake server is using', async () => {
  const ours = await build()
  const asked = published({ [`app-${ours.id}.pack`]: ours.pack })
  const kept = env_with()
  const read: string[] = []
  const env: AppEnv = {
    ...kept,
    APPS: { ...kept.APPS, get: (key, options) => (read.push(key), kept.APPS.get(key, options)) },
  }
  expect(await app_pack(env, ours.id, 10_000_000)).not.toBeNull()
  for (let n = 0; n < 8; n++) {
    await app_pack(env, n.toString(16).padStart(64, '5'), 20_000_000 + n * 61_000).catch(() => null)
  }
  const fetched = asked.length
  const reads = read.filter((key) => key === `app:${ours.id}`).length
  expect(await app_pack(env, ours.id, 30_000_000)).not.toBeNull()
  expect(asked.length).toBe(fetched)
  expect(read.filter((key) => key === `app:${ours.id}`).length).toBe(reads)
})

// Found in review: the handshake server checked a pack against its name when it fetched one, and
// not when it read the copy it had kept.
test('a kept copy whose files are not the ones its name says is not served', async () => {
  const ours = await build()
  const theirs = await build()
  published({})
  const env = env_with(new Map([[`app:${ours.id}`, theirs.pack.slice().buffer]]))
  expect(await app_pack(env, ours.id, 40_000_000)).toBeNull()
})
