// The frame a script runs in: its text is carried so that nothing in it can end the frame's
// script element or reach the frame's own document, and the frame allows no network.

import { expect, test } from 'bun:test'
import { script_api } from '../shared/board_script'
import { harness, sandbox_document } from './script_sandbox'

test('no script text can close its element or leave the worker', () => {
  const hostile = 'board.label("shape:a", "</script><img src=x onerror=alert(1)>")\n// </SCRIPT>'
  const page = sandbox_document(hostile)
  expect(page.match(/<\/script>/gi)).toHaveLength(1)
  expect(page.endsWith('</script>')).toBe(true)
  expect(page).not.toContain('<img')
  expect(page).toContain('\\u003c/script>')

  // The script is data for a worker, never markup or code of the frame itself.
  expect(page).toContain('new Worker(URL.createObjectURL(program))')
  expect(page.indexOf('new Blob([')).toBeLessThan(page.indexOf('\\u003c/script>'))
})

test('the frame allows no network, form or other document', () => {
  const page = sandbox_document('1')
  const policy = /content="([^"]+)"/.exec(page)![1]!
  expect(policy.split('; ')).toEqual([
    "default-src 'none'",
    "script-src 'unsafe-inline' blob:",
    'worker-src blob:',
    "form-action 'none'",
    "base-uri 'none'",
  ])
  expect(policy).not.toMatch(/connect-src|http|\*/)
})

// Agents learn what a script can do from `script_api`, and from nowhere else. So the worker
// offers what the table names, all of it and no more, and a call sends what the page reads.
test('the worker offers what agents are told, and nothing they are not', () => {
  const sent: unknown[] = []
  const scope = { postMessage: (message: unknown) => sent.push(message), addEventListener() {} }
  const made = new Function('self', `${harness}; return { board, handlers }`)(scope) as {
    board: Record<string, (...given: unknown[]) => unknown>
    handlers: Record<string, unknown>
  }
  const offered = [
    ...Object.keys(made.handlers).map((name) => `on:${name}`),
    ...Object.keys(made.board).filter((name) => name !== 'on'),
  ]
  expect(offered.sort()).toEqual(script_api.flatMap((row) => row.names).sort())
  expect(Object.isFrozen(made.board)).toBe(true)

  made.board.tone!({ hz: 440, for: 0.5, extra: 1 })
  made.board.hush!()
  made.board.tone!(null)
  made.board.end!()
  made.board.pose!({ id: 'shape:a', x: 1 })
  made.board.grab!('shape:a')
  expect(sent).toEqual([
    { kind: 'tone', tone: { hz: 440, at: undefined, for: 0.5, gain: undefined, wave: undefined } },
    { kind: 'hush' },
    { kind: 'tone', tone: {} },
    { kind: 'end' },
    { kind: 'pose', poses: [{ id: 'shape:a', x: 1 }] },
    { kind: 'grab', ids: ['shape:a'] },
  ])
})
