import { expect, test } from 'bun:test'
import { stream_frame_bytes_max } from '../shared/request_stream'
import { phrase_words_code_points_max } from '../shared/take'
import { takes_fitted } from './listen_take'

const request = { id: 'event-1', text: 'Talked while sketching: take a\n\nwhich of these?' }
const take = (id: string, count: number, words = 'so the request comes in here') => ({
  id,
  page: 'page:a',
  seconds: count * 3,
  phrases: Array.from({ length: count }, (_, index) => ({
    n: index + 1,
    start_ms: index * 3000,
    end_ms: index * 3000 + 3000,
    ids: [`shape:${id}${index}`],
    text: words,
  })),
})
const read = (line: string) => JSON.parse(line)

test('one take is written in as `take`, and several as `take` and `takes` in order', () => {
  const one = read(takes_fitted(request, [take('a', 3)], stream_frame_bytes_max))
  expect(one.take.phrases).toHaveLength(3)
  expect('takes' in one).toBe(false)
  expect(one.text).toBe(request.text)

  const three = [take('a', 3), take('b', 1), take('c', 2)]
  const several = read(takes_fitted(request, three, stream_frame_bytes_max))
  expect(several.takes.map((each: { id: string }) => each.id)).toEqual(['a', 'b', 'c'])
  expect(several.take).toEqual(several.takes[0])
  expect(several.takes[2].phrases_omitted).toBeUndefined()
})

test('takes too long for one line leave phrases out and say how to read them all', () => {
  const long = 'é'.repeat(phrase_words_code_points_max)
  const takes = [take('a', 40, long), take('b', 4), take('c', 600, long), take('d', 30, long)]
  const line = takes_fitted(request, takes, stream_frame_bytes_max)
  expect(Buffer.byteLength(line)).toBeLessThanOrEqual(stream_frame_bytes_max)
  expect(line.endsWith('\n')).toBe(true)
  const fitted = read(line)
  expect(fitted.id).toBe('event-1')
  expect(fitted.takes).toHaveLength(4)
  expect(fitted.takes[1].phrases).toHaveLength(4)
  expect(fitted.takes[1].phrases_omitted).toBeUndefined()

  for (const index of [0, 2, 3]) {
    const cut = fitted.takes[index]
    expect(cut.phrases.length + cut.phrases_omitted).toBe(takes[index]!.phrases.length)
    expect(cut.phrases.map((phrase: { n: number }) => phrase.n)).toEqual(
      cut.phrases.map((_: unknown, at: number) => at + 1),
    )
    expect(cut.read_with).toBe(`whiteboard-take --binding <file> --take ${cut.id} --out <file>`)
  }

  expect(takes[2]!.phrases).toHaveLength(600)
})

test('on both sides of the limit: a line that just fits is whole, one byte less cuts it', () => {
  const takes = [take('a', 20)]
  const whole = takes_fitted(request, takes, stream_frame_bytes_max)
  const bytes = Buffer.byteLength(whole)
  expect(read(takes_fitted(request, takes, bytes)).take.phrases).toHaveLength(20)
  const cut = read(takes_fitted(request, takes, bytes - 1))
  expect(cut.take.phrases).toHaveLength(10)
  expect(cut.take.phrases_omitted).toBe(10)
})

test('a line with no room for any phrase still goes out, as the request it was', () => {
  const line = takes_fitted(request, [take('a', 2)], 40)
  expect(read(line)).toEqual(request)
})
