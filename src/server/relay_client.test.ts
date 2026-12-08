import { expect, test } from 'bun:test'
import { device_cookie } from '../shared/relay_frames'
import { cookie_plain } from './http_gate'
import { headers_local } from './relay_client'

const token = 'ab'.repeat(32)
const other = 'cd'.repeat(32)

test('only the door device cookie reaches the board from the door', () => {
  const sent = `${cookie_plain}=${other}; ${device_cookie}=${token}; theme=dark`
  const kept = headers_local([['cookie', sent], ['accept', '*/*']], null)

  expect(kept).toEqual([['cookie', `${device_cookie}=${token}`], ['accept', '*/*']])
  expect(headers_local([['cookie', `${cookie_plain}=${other}`]], null)).toEqual([])
})

test('the length goes by its own name, whatever the door sent', () => {
  const sent: [string, string][] = [['content-length', '9'], ['x-relay-length', '1']]

  expect(headers_local(sent, 13)).toEqual([['x-relay-length', '13']])
})
