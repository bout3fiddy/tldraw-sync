import { expect, test } from 'bun:test'
import { PassThrough } from 'node:stream'
import { lines } from './agent_host'

// A thinker that looks at a picture gets it back base64 in one line of megabytes. The host
// reads none of it, and must not hold it: past the bound, the line is passed over to its end,
// and the lines around it are read as ever, however the pipe cuts them.
test('a line past the bound is passed over, and the lines around it are read', async () => {
  const stream = new PassThrough()
  const read: unknown[] = []
  lines(stream, (message) => read.push(message), 1024)

  const picture = JSON.stringify({ type: 'user', data: 'A'.repeat(2 * 1024 * 1024) })
  const sent = `{"n":1}\n${picture}\n{"n":2}\n{"n":`
  for (let at = 0; at < sent.length; at += 700) stream.write(sent.slice(at, at + 700))
  stream.write('3}\n')
  stream.write(`${'B'.repeat(5000)}\n{"n":4}\n`)
  stream.end()
  await new Promise((done) => stream.on('end', done))

  expect(read).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }])
})

test('with no bound, every whole line is read, the long one too', async () => {
  const stream = new PassThrough()
  const read: unknown[] = []
  lines(stream, (message) => read.push(message))

  stream.write(`{"big":"${'C'.repeat(300_000)}"}\n{"n":1}\n`)
  stream.end()
  await new Promise((done) => stream.on('end', done))

  expect(read).toHaveLength(2)
  expect(read[1]).toEqual({ n: 1 })
})
