import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import {
  https_certificate_file,
  https_key_file,
  https_port,
  own_https_check,
  own_https_read,
  own_origin,
} from './own_https'
import { test_pair } from './own_https_fixture'

const one = test_pair('mac-one.example')
const two = test_pair('mac-two.example')
const wild = test_pair('*.example')
const one_certificate = one.cert
const one_key = one.key
const two_key = two.key
const wild_certificate = wild.cert
const wild_key = wild.key

const now_ms = Date.parse('2030-01-01T00:00:00Z')

function data_directory(files: { cert?: string; key?: string; key_mode?: number }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-https-'))

  if (files.cert !== undefined) fs.writeFileSync(path.join(dir, https_certificate_file), files.cert)
  if (files.key !== undefined) {
    fs.writeFileSync(path.join(dir, https_key_file), files.key, { mode: files.key_mode ?? 0o600 })
    fs.chmodSync(path.join(dir, https_key_file), files.key_mode ?? 0o600)
  }

  return dir
}

test('a Mac with a certificate and its key has an https name; one with neither has none', () => {
  const ready = own_https_read(data_directory({ cert: one_certificate, key: one_key }), now_ms)
  expect(ready.kind).toBe('ready')
  if (ready.kind !== 'ready') return
  expect(ready.https.name).toBe('mac-one.example')
  expect(ready.https.expires_ms).toBeGreaterThan(now_ms)
  expect(own_origin(ready.https, 50041)).toBe('https://mac-one.example:50443')
  expect(https_port(50041)).toBe(50443)

  expect(own_https_read(data_directory({}), now_ms)).toEqual({ kind: 'none' })
})

test('half a pair, a wrong key, a wildcard or a key others can read gives no https', () => {
  const refused = (files: { cert?: string; key?: string; key_mode?: number }) => {
    const read = own_https_read(data_directory(files), now_ms)
    expect(read.kind).toBe('refused')
    return read.kind === 'refused' ? read.reason : ''
  }

  expect(refused({ cert: one_certificate })).toContain('has no https.key')
  expect(refused({ key: one_key })).toContain('has no https.crt')
  expect(refused({ cert: one_certificate, key: two_key })).toContain('is not the key of')
  expect(refused({ cert: wild_certificate, key: wild_key })).toContain('not one plain host')
  expect(refused({ cert: one_certificate, key: one_key, key_mode: 0o644 })).toContain(
    'readable by others',
  )
  expect(refused({ cert: 'not a certificate', key: one_key })).toContain('is not a certificate')
  expect(refused({ cert: one_certificate, key: 'not a key' })).toContain('is not a private key')
})

test('a certificate is used only between its dates', () => {
  const before = own_https_check(one_certificate, one_key, Date.parse('2020-01-01T00:00:00Z'))
  const after = own_https_check(one_certificate, one_key, Date.parse('2127-01-01T00:00:00Z'))
  expect(before).toEqual({ kind: 'refused', reason: 'https.crt is not valid yet' })
  expect(after.kind === 'refused' && after.reason.startsWith('https.crt expired')).toBe(true)
})
