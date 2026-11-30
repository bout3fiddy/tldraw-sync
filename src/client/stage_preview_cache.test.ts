import { expect, test } from 'bun:test'
import { preview_size_bytes_max } from '../shared/constants'
import { VirtualTime } from '../simulation/virtual_time'
import { StagePreviewCache } from './stage_preview_cache'

test('stage preview candidates are disposable, byte, time and board bounded', () => {
  const time = new VirtualTime()
  const cache = new StagePreviewCache(time)
  const png = new Blob(['test image'])
  cache.remember('A', 'first', png)
  cache.remember('B', 'second', png)
  cache.remember('A', 'new', png)
  cache.remember('C', 'third', png)
  expect(cache.candidate('B')).toBeUndefined()
  expect(cache.candidate('A')?.hash).toBe('new')
  cache.remember('A', 'oversized', new Blob([new Uint8Array(preview_size_bytes_max + 1)]))
  expect(cache.candidate('A')).toBeUndefined()
  expect(cache.candidate('C')?.png).toBe(png)
  time.run_next(time.now_ms() + 120_000)
  expect(cache.candidate('C')).toBeUndefined()
  cache.remember('A', 'new page', png)
  cache.clear()
  expect(cache.candidate('A')).toBeUndefined()
})
