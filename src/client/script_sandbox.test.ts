// The frame a script runs in: its text is carried so that nothing in it can end the frame's
// script element or reach the frame's own document, and the frame allows no network.

import { expect, test } from 'bun:test'
import { sandbox_document } from './script_sandbox'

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
