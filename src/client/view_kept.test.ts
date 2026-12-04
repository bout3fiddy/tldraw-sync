import { expect, test } from 'bun:test'
import { view_key, view_parse } from './view_kept'

test('a kept view is a camera or nothing', () => {
  expect(view_parse('{"x":-2250.5,"y":-8900,"z":0.4}')).toEqual({ x: -2250.5, y: -8900, z: 0.4 })
  expect(view_parse('{"x":1,"y":2,"z":1,"more":"is left"}')).toEqual({ x: 1, y: 2, z: 1 })

  for (const text of [null, '', 'null', '[]', '{"x":1,"y":2}', '{"x":"1","y":2,"z":1}']) {
    expect(view_parse(text)).toBeNull()
  }

  for (const text of ['{"x":1,"y":2,"z":0}', '{"x":1,"y":2,"z":-1}', '{"x":1e9,"y":2,"z":1}']) {
    expect(view_parse(text)).toBeNull()
  }

  expect(view_parse(`{"x":1,"y":2,"z":1,"pad":"${'p'.repeat(200)}"}`)).toBeNull()
})

test('each board keeps its own view', () => {
  expect(view_key('7592756392000006')).toBe('tldraw-sync.camera.7592756392000006')
  expect(view_key('1')).not.toBe(view_key('2'))
})
