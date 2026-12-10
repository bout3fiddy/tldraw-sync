// the drawer's port, opened as a host opens it and called as whiteboard-draw calls it.

import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  port_answer_read,
  port_ask,
  port_file,
  port_read,
  port_write,
  drawer_system,
  type PortAnswer,
} from './drawer_port'

const ports: http.Server[] = []
afterEach(() => ports.splice(0).forEach((server) => server.close()))

// A port that answers a drawing waited on with what it was asked, as drawn, and one not
// waited on as handed over.
async function port_open(token: string): Promise<{ port: number; token: string }> {
  const server = http.createServer((request, response) => {
    void port_answer_read(request, token).then((asked) => {
      if ('status' in asked) return port_write(response, asked.status, asked.body)

      const answer: PortAnswer = asked.wait
        ? { code: 'drawn', answer: `Drew: ${asked.text}` }
        : { code: 'handed', answer: 'The drawer has it.' }
      port_write(response, 200, answer)
    })
  })
  ports.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as { port: number }).port, token }
}

test('an agent hands its drawer a drawing through the port and reads what it drew', async () => {
  const drawer = await port_open('word')
  expect(await port_ask(drawer, 'three cards in a row', 5)).toEqual({
    code: 'drawn',
    answer: 'Drew: three cards in a row',
  })
  expect(await port_ask(drawer, 'three cards in a row', null)).toEqual({
    code: 'handed',
    answer: 'The drawer has it.',
  })
})

test('the port turns away a caller without its word, and words that are none', async () => {
  const drawer = await port_open('word')
  expect(await port_ask({ ...drawer, token: 'guess' }, 'a card', 5)).toMatchObject({
    code: 'not_authorized',
  })
  expect(await port_ask(drawer, '   ', 5)).toMatchObject({ code: 'invalid_request' })
  expect(await port_ask(drawer, 'x'.repeat(5000), 5)).toMatchObject({ code: 'invalid_request' })
  const flood = await port_ask(drawer, 'x'.repeat(200_000), 5)
  expect(flood === null || flood.code === 'too_long').toBe(true)
  const got = await fetch(`http://127.0.0.1:${drawer.port}/draw`)
  expect(got.status).toBe(404)
})

test('a port that is not there answers nothing, and its file reads as no drawer', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'drawer-port-'))
  const binding = path.join(folder, 'a.binding')
  expect(port_read(binding)).toBeNull()
  fs.writeFileSync(port_file(binding), 'not json')
  expect(port_read(binding)).toBeNull()
  fs.writeFileSync(port_file(binding), JSON.stringify({ port: 1, token: 'word' }))
  expect(port_read(binding)).toEqual({ port: 1, token: 'word' })
  expect(await port_ask({ port: 1, token: 'word' }, 'a card', 2)).toBeNull()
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
