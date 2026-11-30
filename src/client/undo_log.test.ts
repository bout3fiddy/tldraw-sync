// The opt-in undo log, without a browser: it is silent unless enabled, keeps a bounded number
// of lines, and a line can hold only the name of an event, counts and yes or no. Its sources
// are also read for any way to send or keep what it records, since the log must have none.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import type { HistoryState } from './native_history'
import {
  UndoLog,
  undo_log_enabled,
  undo_log_hash,
  undo_log_line,
  undo_log_lines_max,
} from './undo_log'

const state: HistoryState = {
  undo_next: 'person',
  redo_next: 'none',
  undo_depth: 7,
  redo_depth: null,
  undo_floor: 3,
  redo_floor: 0,
  undo_count: 9,
  redo_count: 1,
  undo_steps: 2,
  redo_steps: 0,
  queued: 0,
  waiting: true,
}

// Frames that pass only when the test says so.
function frames() {
  const waiting: (() => void)[] = []
  const frame = (run: () => void) => void waiting.push(run)
  const pass = () => {
    for (const run of waiting.splice(0)) run()
  }
  return { frame, pass, waiting }
}

test('a line holds the event, counts and yes or no, and nothing of the board', () => {
  const surface = { store_shapes: 4, nodes: 4, nodes_hidden: 1 }
  expect(undo_log_line(12, 'undo', state, surface, true)).toBe(
    '#12 undo next=person/none depth=7/limit floor=3/0 count=9/1 agent=2/0 queued=0 waiting=1' +
      ' store=4 nodes=4 hidden=1 online=1',
  )
  expect(undo_log_line(1, 'painted', null, surface, false)).toBe(
    '#1 painted store=4 nodes=4 hidden=1 online=0',
  )
  expect(undo_log_line(2, 'offline', null, null, false)).toBe('#2 offline online=0')
})

test('the log is silent unless enabled, and keeps only its newest lines', () => {
  const { frame, pass, waiting } = frames()
  const log = new UndoLog(frame)
  log.record('undo', state)
  log.connection(true)
  log.redraw()
  expect([log.lines.get(), waiting]).toEqual([[], []])

  // Enabled: each event is one line, and one more two frames later for what was painted.
  log.enabled = true
  log.record('undo', state)
  log.record('stepped', state)
  expect(log.lines.get().map((line) => line.split(' ')[1])).toEqual(['undo', 'stepped'])
  pass()
  expect(log.lines.get()).toHaveLength(2)
  pass()
  expect(log.lines.get().map((line) => line.split(' ')[1])).toEqual(['undo', 'stepped', 'painted'])
  log.connection(false)
  expect(log.lines.get().at(-1)).toBe('#4 offline online=0')

  for (let i = 0; i < undo_log_lines_max + 5; i++) log.record('redo', state)

  pass()
  pass()
  const lines = log.lines.get()
  expect(lines).toHaveLength(undo_log_lines_max)
  expect(lines.at(-1)).toBe(`#${4 + undo_log_lines_max + 5 + 1} painted online=0`)

  for (const line of lines) expect(line).toMatch(/^#\d+ [a-z_]+( [a-z]+=[a-z0-9/]+)+$/)
})

test('only the exact ending turns the log on', () => {
  expect(undo_log_enabled(undo_log_hash)).toBe(true)

  for (const hash of ['', '#', '#undo', '#undo-log=1', '#enroll=x&undo-log']) {
    expect(undo_log_enabled(hash)).toBe(false)
  }
})

test('the log has no way to send or keep what it records', () => {
  const reach = /fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource|Storage|indexedDB|cookie/

  for (const file of ['undo_log.ts', 'undo_log_panel.tsx']) {
    const source = fs.readFileSync(path.join(import.meta.dir, file), 'utf8')
    const code = source
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n')
    expect([file, reach.exec(code)?.[0] ?? null]).toEqual([file, null])
  }
})
