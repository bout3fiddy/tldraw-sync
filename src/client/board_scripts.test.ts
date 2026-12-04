// Goal: a stop that stands for its script's hidden shape comes and goes with the shape under it.
// Method: step what stands through a start, new words, a stop, and a start again mid-way.

import { expect, test } from 'bun:test'
import { standing_next, type Standing } from './board_scripts'

const stand = (said: string, phase: Standing['phase']) => new Map([['a', { said, phase }]])
const none = new Map<string, Standing>()

test('a standing stop comes, keeps its words as it goes, and can come again', () => {
  const coming = standing_next(none, new Map([['a', 'Stop']]))
  expect(coming).toEqual(stand('Stop', 'coming'))

  // New words do not start it coming again, and nothing new leaves the very same object.
  expect(standing_next(coming, new Map([['a', 'Bar 2']]))).toEqual(stand('Bar 2', 'coming'))
  const there = stand('Bar 2', 'there')
  expect(standing_next(there, new Map([['a', 'Bar 3']]))).toEqual(stand('Bar 3', 'there'))
  expect(standing_next(there, new Map([['a', 'Bar 2']])).get('a')).toBe(there.get('a'))

  const going = standing_next(there, new Map())
  expect(going).toEqual(stand('Bar 2', 'going'))
  expect(standing_next(going, new Map()).get('a')).toBe(going.get('a'))
  expect(standing_next(going, new Map([['a', 'Stop']]))).toEqual(stand('Stop', 'coming'))
  expect(standing_next(none, new Map())).toEqual(none)
})
