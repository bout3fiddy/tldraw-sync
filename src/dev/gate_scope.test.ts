import { expect, test } from 'bun:test'
import { gate_scope } from './gate_scope'

test('words and the gate’s own scripts ask for the unit tests alone', () => {
  expect(gate_scope(['AGENTS.md'])).toBe('unit')
  expect(gate_scope(['docs/specs/a.md', 'src/dev/gate.ts', 'site/notes.md'])).toBe('unit')
})

test('the landing page and the docs ask for the site’s journey', () => {
  expect(gate_scope(['site/index.html'])).toBe('site')
  expect(gate_scope(['src/docs/pages/cli.ts', 'README.md', 'tests/site.e2e.ts'])).toBe('site')
  expect(gate_scope(['src/site/worker.ts', 'wrangler.jsonc'])).toBe('site')
})

test('anything else, anything unknown, and nothing at all ask for everything', () => {
  expect(gate_scope(['src/client/chat.ts'])).toBe('full')
  expect(gate_scope(['site/index.html', 'src/server/board.ts'])).toBe('full')
  expect(gate_scope(['tests/phone.e2e.ts'])).toBe('full')
  expect(gate_scope(['.github/workflows/gate.yml'])).toBe('full')
  expect(gate_scope(['package.json'])).toBe('full')
  expect(gate_scope(['brand_new/thing.ts'])).toBe('full')
  expect(gate_scope([])).toBe('full')
})
