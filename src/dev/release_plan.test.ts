import { expect, test } from 'bun:test'
import { release_notes, release_too_soon, version_next } from './release_plan'

test('the next number steps from the current one', () => {
  expect(version_next('2.0.0', 'patch')).toBe('2.0.1')
  expect(version_next('2.0.9', 'minor')).toBe('2.1.0')
  expect(version_next('2.3.4', 'major')).toBe('3.0.0')
})

test('a number given must be a number, and newer', () => {
  expect(version_next('2.0.0', '2.1.0')).toBe('2.1.0')
  expect(version_next('2.1.0', '2.0.5')).toBeNull()
  expect(version_next('2.1.0', '2.1.0')).toBeNull()
  expect(version_next('2.1.0', '1.9.9')).toBeNull()
  expect(version_next('2.1.0', '3.0.0')).toBe('3.0.0')
  for (const bad of ['', 'v2.1.0', '2.1', '2.1.0-beta', '2.1.0; rm', 'latest']) {
    expect(version_next('2.0.0', bad)).toBeNull()
  }
  expect(version_next('not a version', 'patch')).toBeNull()
})

test('the notes are each commit\'s first sentence, newest first', () => {
  const notes = release_notes([
    'Show who is at work. The person asked for it, e.g. on Home.',
    'Fix the port check',
    '',
    'Keep v2.0 boards. They open as before.',
  ])
  expect(notes).toBe('- Show who is at work\n- Fix the port check\n- Keep v2.0 boards')
})

test('long notes and long lists are cut, and say so', () => {
  expect(release_notes(['x'.repeat(500)])).toBe(`- ${'x'.repeat(240)}…`)
  const many = Array.from({ length: 205 }, (_, index) => `Change ${index}. Why.`)
  const lines = release_notes(many).split('\n')
  expect(lines.length).toBe(201)
  expect(lines[200]).toBe('- and 5 more')
})

test('a release within a day of the last is too soon, and one a day after is not', () => {
  const day_ms = 24 * 60 * 60 * 1000
  expect(release_too_soon(null, 5)).toBe(false)
  expect(release_too_soon(1000, 1000 + day_ms - 1)).toBe(true)
  expect(release_too_soon(1000, 1000 + day_ms)).toBe(false)
})
