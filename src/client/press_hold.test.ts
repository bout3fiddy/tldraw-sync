import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { hold_ms, hold_sure_ms, PressHold } from './press_hold'

const at = (x: number, y = 0, pointerId = 1) => ({ pointerId, clientX: x, clientY: y, button: 0 })
const click = { detail: 1 }

function button() {
  const seen: string[] = []
  const state = { able: true }
  const press = new PressHold(() => ({
    able: () => state.able,
    sure: () => seen.push('sure'),
    held: () => seen.push('held'),
    let_go: () => seen.push('let go'),
  }))
  return { press, seen, state }
}

beforeEach(() => void jest.useFakeTimers())
afterEach(() => void jest.useRealTimers())

test('a tap is only a tap: nothing is got ready, and its click acts', () => {
  const { press, seen } = button()
  press.down(at(10))
  jest.advanceTimersByTime(hold_sure_ms - 1)
  press.end()
  jest.advanceTimersByTime(hold_ms * 2)
  expect(seen).toEqual([])
  expect(press.tapped(click)).toBe(true)
})

test('a hold is sure, then held, and its click is no tap; the next press is', () => {
  const { press, seen } = button()
  press.down(at(10))
  jest.advanceTimersByTime(hold_sure_ms)
  expect(seen).toEqual(['sure'])
  jest.advanceTimersByTime(hold_ms - hold_sure_ms)
  expect(seen).toEqual(['sure', 'held'])
  press.end()
  expect(press.tapped(click)).toBe(false)
  press.down(at(10))
  press.end()
  expect(press.tapped(click)).toBe(true)
  expect(seen).toEqual(['sure', 'held'])
})

test('lifted between, it is let go and is still a tap', () => {
  const { press, seen } = button()
  press.down(at(10))
  jest.advanceTimersByTime(hold_ms - 1)
  press.end()
  jest.advanceTimersByTime(hold_ms)
  expect(seen).toEqual(['sure', 'let go'])
  expect(press.tapped(click)).toBe(true)
})

test('slid away it is let go; a small tremble and another finger are not a slide', () => {
  const { press, seen } = button()
  press.down(at(10))
  jest.advanceTimersByTime(hold_sure_ms)
  press.move(at(20))
  press.move(at(400, 0, 2))
  press.down(at(400, 0, 2))
  expect(seen).toEqual(['sure'])
  press.move(at(40))
  expect(seen).toEqual(['sure', 'let go'])
  jest.advanceTimersByTime(hold_ms)
  expect(seen).toEqual(['sure', 'let go'])
})

test('where it may not be held every press is a tap, and keys always tap', () => {
  const { press, seen, state } = button()
  press.down(at(10))
  jest.advanceTimersByTime(hold_ms)
  press.end()

  // The hold's click never came. A key has no press, and a new press forgets the old one.
  expect(press.tapped({ detail: 0 })).toBe(true)
  state.able = false
  press.down(at(10))
  jest.advanceTimersByTime(hold_ms * 2)
  press.end()
  expect(press.tapped(click)).toBe(true)
  expect(seen).toEqual(['sure', 'held'])
})
