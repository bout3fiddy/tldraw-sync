import { expect, test } from 'bun:test'
import { machine_word } from './machine_word'

test('a Mac is called a Mac, and Linux, in its container too, this computer', () => {
  expect(machine_word('darwin')).toBe('Mac')
  expect(machine_word('linux')).toBe('computer')
})
