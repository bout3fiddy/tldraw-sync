import { expect, test } from 'bun:test'
import { HttpWork } from '../src/server/http_work'

test('shutdown stops admission and waits for both successful and rejected operations', async () => {
  const work = new HttpWork()
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  const a = work.run(() => first.promise)
  const b = work.run(() => second.promise)
  let stopped = false
  const drain = work.close().then(() => { stopped = true })
  const late = work.run(() => { throw Error('late write') })
  expect((await late)?.status).toBe(503)
  first.resolve(new Response(null, { status: 204 }))
  expect((await a)?.status).toBe(204)
  expect(stopped).toBe(false)
  second.reject(Error('disk unavailable'))
  await expect(b).rejects.toThrow('disk unavailable')
  await drain
  expect(stopped).toBe(true)
})
