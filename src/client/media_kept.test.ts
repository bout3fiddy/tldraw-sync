import { describe, expect, test } from 'bun:test'
import { media_bytes_max, media_evicted, media_key, media_requests_max } from './media_kept'

const mib = 1024 * 1024
const one = (n: number, bytes: number) => ({ key: `k${n}`, at_ms: n, bytes })

describe('media kept on the sending device', () => {
  test('nothing goes while the count and the bytes fit', () => {
    const kept = Array.from({ length: media_requests_max - 1 }, (_, n) => one(n, mib))
    expect(media_evicted(kept, one(100, mib))).toEqual([])
  })

  test('one over the count lets the oldest go', () => {
    const kept = Array.from({ length: media_requests_max }, (_, n) => one(n + 1, mib)).reverse()
    expect(media_evicted(kept, one(100, mib))).toEqual(['k1'])
  })

  test('a large video lets as many old ones go as its room needs, oldest first', () => {
    const kept = [one(3, 300 * mib), one(1, 400 * mib), one(2, 300 * mib)]
    expect(media_evicted(kept, one(9, 512 * mib))).toEqual(['k1', 'k2'])
    expect(media_evicted(kept, one(9, media_bytes_max))).toEqual(['k1', 'k2', 'k3'])
  })

  test('the same message kept again takes its own place', () => {
    const kept = Array.from({ length: media_requests_max }, (_, n) => one(n, mib))
    expect(media_evicted(kept, one(5, mib))).toEqual([])
  })

  test('a message is kept by its board and request', () => {
    const request_id = '01a251aa-cd09-796f-9cd0-b3be8a249c4d'
    expect(media_key('7592756392000006', request_id)).toBe(`7592756392000006/${request_id}`)
    expect(() => media_key('7592756392000006', 'not-a-request')).toThrow()
  })
})
