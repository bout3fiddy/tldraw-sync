// What Node runs in place of Bun must give what Bun gives: the same checksum on every saved
// board, the same type for every file of the page, the same agents from agents.toml.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { request_id_pattern } from '../shared/whiteboard'
import { file_type, toml_parse, uuid_v7, which } from './runtime'
import { wyhash } from './wyhash'

test('the checksum is Bun’s own for every length, and for bytes inside a larger buffer', () => {
  for (let length = 0; length < 300; length++) {
    const bytes = crypto.getRandomValues(new Uint8Array(length))
    expect(wyhash(bytes)).toBe(BigInt(Bun.hash.wyhash(bytes)))
  }
  const large = crypto.getRandomValues(new Uint8Array(70_000))
  const inside = large.subarray(13, 65_013)
  expect(wyhash(inside)).toBe(BigInt(Bun.hash.wyhash(inside)))
})

test('each file the page is built of has the type Bun gives it', () => {
  const names = ['index.html', 'a.js', 'a.css', 'a.svg', 'a.png', 'a.woff2', 'a.json', 'a.br',
    'a.gz', 'manifest.webmanifest', 'a.wasm', 'a.unknown']
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-types-'))

  try {
    for (const name of names) {
      const file = path.join(directory, name)
      fs.writeFileSync(file, '')
      expect(`${name} ${file_type(file)}`).toBe(`${name} ${Bun.file(file).type}`)
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('agents.toml reads as Bun read it', () => {
  const text = [
    '# Agents',
    '[Claude]',
    'start = "claude"',
    'permissions = "auto"',
    'folder = "~/Projects"',
    '',
    '[ChatGPT]',
    "start = 'codex'",
    'permissions = "ask"',
    'folder = "~"',
  ].join('\n')
  expect(toml_parse(text)).toEqual(Bun.TOML.parse(text) as Record<string, unknown>)
  expect(() => toml_parse('[Claude\nstart = ')).toThrow()
})

test('a key is a UUIDv7 that carries the time it was made', () => {
  const now_ms = Date.now()
  const key = uuid_v7(now_ms)
  expect(request_id_pattern.test(key)).toBe(true)
  expect(parseInt(key.replaceAll('-', '').slice(0, 12), 16)).toBe(now_ms)
  expect(uuid_v7(now_ms)).not.toBe(key)
})

test('a program is found on PATH as the shell would find it', () => {
  expect(which('sh')).toBe(Bun.which('sh'))
  expect(which('sh', '/nowhere:/bin')).toBe('/bin/sh')
  expect(which('no-such-program-here')).toBeNull()
  expect(which('sh', '')).toBeNull()
  expect(which('/bin/sh', '')).toBe('/bin/sh')
})
