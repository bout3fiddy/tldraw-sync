import { expect, test } from 'bun:test'
import { threads_of } from './talk_threads'

test('phrases with nothing drawn have no thread, and the rest one each', () => {
  const threads = threads_of([
    { n: 1, ids: ['shape:a'] },
    { n: 2, ids: [] },
    { n: 3, ids: ['shape:b', 'shape:c'] },
  ])
  expect(threads).toEqual([
    { ids: ['shape:a'], ns: [1] },
    { ids: ['shape:b', 'shape:c'], ns: [3] },
  ])
})

test('a drawing tapped and talked about again gathers what was said of it', () => {
  const threads = threads_of([
    { n: 1, ids: ['shape:person'] },
    { n: 2, ids: ['shape:mail'] },
    { n: 3, ids: ['shape:person'] },
    { n: 4, ids: ['shape:person', 'shape:hat'] },
  ])
  expect(threads).toEqual([
    { ids: ['shape:person', 'shape:hat'], ns: [1, 3, 4] },
    { ids: ['shape:mail'], ns: [2] },
  ])
})

test('a phrase that shares a shape with two threads ties them into one, in order', () => {
  const threads = threads_of([
    { n: 1, ids: ['shape:a'] },
    { n: 2, ids: ['shape:b'] },
    { n: 3, ids: ['shape:c'] },
    { n: 4, ids: ['shape:c', 'shape:a'] },
  ])
  expect(threads).toEqual([
    { ids: ['shape:a', 'shape:c'], ns: [1, 3, 4] },
    { ids: ['shape:b'], ns: [2] },
  ])
})
