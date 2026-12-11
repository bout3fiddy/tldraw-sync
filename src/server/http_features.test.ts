// A flag on a real server and port: the page is told which features are on, and every route
// of a feature switched off answers as a route that is not there, for whoever asks and however,
// from the next request, with nothing started again.

import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feature_switch } from '../cli/features_kept'
import { feature_names, features } from '../shared/features'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { server_start, static_files_load } from './http'
import { packs_paths } from './http_packs'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-features-'))
const statics = path.join(directory, 'static')
const machine_key = '02'.repeat(32)
const mac = { authorization: `Bearer ${machine_key}` }
let home = ''
let registry: BoardRegistry
let server: Awaited<ReturnType<typeof server_start>>
let origin: string

fs.mkdirSync(statics)
const page = '<!doctype html><html><title>Board</title></html>'
fs.writeFileSync(path.join(statics, 'index.html'), page)

beforeEach(async () => {
  home = path.join(fs.mkdtempSync(path.join(directory, 'run-')), 'home')
  settings_serve(home)
  registry = BoardRegistry.open(registry_environment_simulated(time_real))
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    machine_key,
    static_files: static_files_load(statics),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  origin = `http://127.0.0.1:${server.port}`
})

afterEach(() => {
  server.stop(true)
  registry.destroy()
  settings_serve(null)
})

afterAll(() => {
  fs.rmSync(directory, { recursive: true })
})

const said = async (response: Response) => (await response.json()) as Record<string, unknown>
const now = async () => (await said(await fetch(`${origin}/api/features`))).features

test('the page is told each feature as released, then as this computer switched it', async () => {
  const released = Object.fromEntries(feature_names.map((name) => [name, features[name].on]))
  expect(await now()).toEqual(released)

  for (const name of feature_names) {
    feature_switch(home, name, false)
    expect(await now()).toMatchObject({ [name]: false })
    feature_switch(home, name, true)
    expect(await now()).toMatchObject({ [name]: true })
  }

  const posted = await fetch(`${origin}/api/features`, { method: 'POST', headers: mac })
  expect(posted.status).toBe(405)
})

test('every route of a feature switched off is not there, then is back', async () => {
  for (const name of feature_names) {
    for (const route of features[name].routes) {
      const asked = [route, `${route}/anything`]
      feature_switch(home, name, false)

      for (const pathname of asked) {
        for (const method of ['GET', 'POST']) {
          const body = method === 'POST' ? '{}' : undefined
          const response = await fetch(`${origin}${pathname}`, { method, headers: mac, body })
          expect(response.status).toBe(404)
          expect(await said(response)).toMatchObject({ code: 'feature_off' })
        }
      }

      feature_switch(home, name, true)
      const back = await fetch(`${origin}${route}`, { headers: mac })
      expect((await said(back)).code).not.toBe('feature_off')
    }
  }
})

test('every packs route is behind the packs flag, and the rest of the app is not', async () => {
  feature_switch(home, 'packs', false)

  for (const pathname of packs_paths) {
    const response = await fetch(`${origin}${pathname}`, { headers: mac })
    expect(await said(response)).toMatchObject({ code: 'feature_off' })
  }

  expect((await fetch(`${origin}/api/sessions`, { headers: mac })).status).toBe(200)
  expect((await fetch(`${origin}/api/settings`, { headers: mac })).status).toBe(200)
})
