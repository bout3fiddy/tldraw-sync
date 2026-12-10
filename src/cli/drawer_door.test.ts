// The drawer's door, opened as a host opens it and called as whiteboard-draw calls it.

import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  door_answer_read,
  door_ask,
  door_file,
  door_read,
  door_write,
  drawer_system,
  type DoorAnswer,
} from './drawer_door'

const doors: http.Server[] = []
afterEach(() => doors.splice(0).forEach((door) => door.close()))

// A door that answers a drawing waited on with what it was asked, as drawn, and one not
// waited on as handed over.
async function door_open(token: string): Promise<{ port: number; token: string }> {
  const door = http.createServer((request, response) => {
    void door_answer_read(request, token).then((asked) => {
      if ('status' in asked) return door_write(response, asked.status, asked.body)

      const answer: DoorAnswer = asked.wait
        ? { code: 'drawn', answer: `Drew: ${asked.text}` }
        : { code: 'handed', answer: 'The drawer has it.' }
      door_write(response, 200, answer)
    })
  })
  doors.push(door)
  await new Promise<void>((resolve) => door.listen(0, '127.0.0.1', resolve))
  return { port: (door.address() as { port: number }).port, token }
}

test('an agent hands its drawer a drawing through the door and reads what it drew', async () => {
  const door = await door_open('word')
  expect(await door_ask(door, 'three cards in a row', 5)).toEqual({
    code: 'drawn',
    answer: 'Drew: three cards in a row',
  })
  expect(await door_ask(door, 'three cards in a row', null)).toEqual({
    code: 'handed',
    answer: 'The drawer has it.',
  })
})

test('the door turns away a caller without its word, and words that are none', async () => {
  const door = await door_open('word')
  expect(await door_ask({ ...door, token: 'guess' }, 'a card', 5)).toMatchObject({
    code: 'not_authorized',
  })
  expect(await door_ask(door, '   ', 5)).toMatchObject({ code: 'invalid_request' })
  expect(await door_ask(door, 'x'.repeat(5000), 5)).toMatchObject({ code: 'invalid_request' })
  const flood = await door_ask(door, 'x'.repeat(200_000), 5)
  expect(flood === null || flood.code === 'too_long').toBe(true)
  const got = await fetch(`http://127.0.0.1:${door.port}/draw`)
  expect(got.status).toBe(404)
})

test('a door that is not there answers nothing, and its file reads as no drawer', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'drawer-door-'))
  const binding = path.join(folder, 'a.binding')
  expect(door_read(binding)).toBeNull()
  fs.writeFileSync(door_file(binding), 'not json')
  expect(door_read(binding)).toBeNull()
  fs.writeFileSync(door_file(binding), JSON.stringify({ port: 1, token: 'word' }))
  expect(door_read(binding)).toEqual({ port: 1, token: 'word' })
  expect(await door_ask({ port: 1, token: 'word' }, 'a card', 2)).toBeNull()
  fs.rmSync(folder, { recursive: true })
})

test('the drawer is told what it is, its binding, the styles, the parts and the commands', () => {
  const board = { folder: '/b/Music (aa)', parts: '/b/parts' }
  const system = drawer_system('Sprocket', '/tmp/a.binding', board, 'PRIMER')
  expect(system).toContain('part of Sprocket, an agent entity')
  expect(system).toContain('HANDUP:')
  expect(system).toContain('/tmp/a.binding')
  expect(system).toContain('/b/Music (aa)/style.md says')
  expect(system).toContain('--file - --json')
  expect(system).toContain('/b/parts')
  expect(system.endsWith('PRIMER')).toBe(true)
  expect(drawer_system('Sprocket', '/tmp/a.binding', null, 'PRIMER')).not.toContain('/style.md')
})
