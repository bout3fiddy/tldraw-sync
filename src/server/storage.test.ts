// The envelope is what stands between a damaged file and a silently wrong board, so most of
// these tests feed it damage.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { document_hash } from '../shared/document_hash'
import type { BoardEvent } from '../shared/whiteboard'
import { BoardEvents } from './board_events'
import { disk_open, envelope_decode, envelope_encode, event_journal_bytes_max } from './storage'
import { session_storage } from './storage'

const payload = new TextEncoder().encode('{"documents":[]}')
const encoded = envelope_encode({ kind: 'board', label: '-', payload })

test('an envelope decodes to what was encoded', () => {
  const decoded = envelope_decode(encoded, 'board')
  expect(decoded.ok).toBe(true)
  if (decoded.ok) {
    expect(decoded.envelope.label).toBe('-')
    expect([...decoded.envelope.payload]).toEqual([...payload])
  }
})

test('an empty payload is a valid envelope', () => {
  const empty = envelope_encode({ kind: 'image', label: 'abc', payload: new Uint8Array(0) })
  expect(envelope_decode(empty, 'image').ok).toBe(true)
})

test('every single flipped bit is detected', () => {
  for (let index = 0; index < encoded.byteLength; index += 1) {
    for (let bit = 0; bit < 8; bit += 1) {
      const damaged = encoded.slice()
      damaged[index] = (damaged[index] as number) ^ (1 << bit)
      expect(envelope_decode(damaged, 'board').ok).toBe(false)
    }
  }
})

test('every truncation is detected', () => {
  for (let size = 0; size < encoded.byteLength; size += 1) {
    expect(envelope_decode(encoded.subarray(0, size), 'board').ok).toBe(false)
  }
})

test('trailing bytes are detected', () => {
  const padded = new Uint8Array([...encoded, 0])
  expect(envelope_decode(padded, 'board')).toEqual({
    ok: false, reason: 'payload is truncated or padded',
  })
})

test('a file of the wrong kind is refused', () => {
  expect(envelope_decode(encoded, 'image')).toEqual({ ok: false, reason: 'expected a image file' })
})

test('garbage is refused without throwing', () => {
  expect(envelope_decode(new Uint8Array(0), 'board').ok).toBe(false)
  expect(envelope_decode(new Uint8Array(1000).fill(0x41), 'board').ok).toBe(false)
})

test('session cleanup never follows directory links or recursively removes unknown files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-cleanup-'))
  try {
    const storage = session_storage(root)
    const id = '1111111111111111'
    const parent = path.join(root, 'sessions')
    const directory = path.join(parent, id)
    const original = path.join(root, 'board.snapshot')
    fs.writeFileSync(original, 'default ink')
    fs.symlinkSync(root, parent)
    expect(() => storage.disk_remove(id)).toThrow('Unsafe board directory')
    fs.unlinkSync(parent)
    fs.mkdirSync(parent)
    fs.symlinkSync(root, directory)
    expect(() => storage.disk_remove(id)).toThrow('Unsafe board directory')
    fs.unlinkSync(directory)
    expect(() => storage.disk_board('default')).toThrow()
    expect(() => storage.disk_remove('../')).toThrow()
    storage.disk_board(id).write_atomic('cleaned.state', encoded)
    fs.symlinkSync(original, path.join(directory, 'board.snapshot'))
    const unrelated = path.join(directory, 'other')
    fs.mkdirSync(unrelated)
    fs.writeFileSync(path.join(unrelated, 'board.snapshot'), 'not board data')
    storage.disk_remove(id)
    storage.disk_remove(id)
    expect(fs.readdirSync(directory)).toEqual(['other'])
    expect(fs.readFileSync(original, 'utf8')).toBe('default ink')
    expect(fs.readFileSync(path.join(unrelated, 'board.snapshot'), 'utf8')).toBe('not board data')
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})

test('a full journal with selected shapes and replies reopens on the real disk', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-chat-'))

  try {
    const disk = disk_open(directory)
    const shapes = [{ id: 'shape:note', typeName: 'shape', words: 'a'.repeat(11000) }]
    const hash = document_hash(shapes)
    const text = '📝'.repeat(3900)
    const events = Array.from({ length: 64 }, (_, n): BoardEvent => ({
      id: n.toString(16).padStart(36, '0'), kind: 'sketch_notify', state: 'updated',
      created_at_ms: n, include_sketch: false, sketch_hash: hash, text, message: text,
      request_id: `00000000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`,
      selection: { session: 'default', ids: ['shape:note'], hash }, selected_shapes: shapes,
    }))
    const payload = new TextEncoder().encode(JSON.stringify({ events, retired_through_ms: -1 }))
    expect(payload.length).toBeGreaterThan(2 * 1024 * 1024)
    disk.write_atomic('events.state', envelope_encode({ kind: 'events', label: '-', payload }))
    const board = BoardEvents.open(disk)
    expect(board.chat().events).toEqual(events)
    const key = '00000000-0000-7000-8000-000000000000'
    const receipt = board.say(key, text, 0)
    const reopened = BoardEvents.open(disk)
    expect(reopened.say(key, text, 1)).toEqual(receipt)
    expect(reopened.chat().events).toEqual(events)

    fs.truncateSync(path.join(directory, 'events.state'), event_journal_bytes_max + 1)
    expect(() => BoardEvents.open(disk)).toThrow('Invalid events.state file.')
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})

test('the real disk replaces a file whole and leaves no temporary file behind', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-disk-'))
  try {
    const disk = disk_open(directory)
    expect(disk.read('board.snapshot')).toBeNull()

    disk.write_atomic('board.snapshot', new Uint8Array([1, 2, 3]))
    disk.write_atomic('board.snapshot', new Uint8Array([4, 5]))
    expect([...(disk.read('board.snapshot') as Uint8Array)]).toEqual([4, 5])
    expect(fs.readdirSync(directory)).toEqual(['board.snapshot'])
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
})
