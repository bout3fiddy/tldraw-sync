import { expect, test } from 'bun:test'
import { page_beside, page_day, page_opening, page_title, pages_listed } from './board_pages'
import { page_opening_install } from './board_pages_view'
import { page_name_clean } from '../shared/page_name'

const page = (id: string, index: string, started_ms?: number, name?: string) => ({
  id,
  index,
  ...(name !== undefined && { name }),
  ...(started_ms !== undefined && { meta: { started_ms } }),
})

test('pages are numbered oldest first, and the first is as old as the board', () => {
  const listed = pages_listed(
    [page('page:c', 'a3', 30), page('page:page', 'a1'), page('page:b', 'a2')],
    10,
  )
  expect(listed).toEqual([
    { id: 'page:page', number: 1, name: null, started_ms: 10 },
    { id: 'page:b', number: 2, name: null, started_ms: null },
    { id: 'page:c', number: 3, name: null, started_ms: 30 },
  ])
  expect(pages_listed([page('page:x', 'a1', Number.NaN)], null)[0]!.started_ms).toBeNull()
})

// tldraw names a page by its number, as the board's own New page does: that is no name. A page
// renamed is called by what it was named, on every screen.
test('a page is called by its name, or by its number until it has one', () => {
  const listed = pages_listed(
    [
      page('page:a', 'a1', 1, 'Page 1'),
      page('page:b', 'a2', 2, 'Login flow'),
      page('page:c', 'a3', 3, '  '),
      page('page:d', 'a4', 4, 'Page 9'),
    ],
    null,
  )
  expect(listed.map((p) => p.name)).toEqual([null, 'Login flow', null, null])
  expect(listed.map(page_title)).toEqual(['Page 1', 'Login flow', 'Page 3', 'Page 4'])
  expect(page_name_clean('  Login \n  flow ')).toBe('Login flow')
  expect(page_name_clean(' \t ')).toBeNull()
  expect(page_name_clean('x'.repeat(80))).toBe('x'.repeat(60))
})

test('a device opens on the page it was on, or else the newest', () => {
  const listed = pages_listed([page('page:a', 'a1'), page('page:b', 'a2')], null)
  expect(page_opening(listed, 'page:a')).toBe('page:a')
  expect(page_opening(listed, 'page:gone')).toBe('page:b')
  expect(page_opening(listed, null)).toBe('page:b')
})

test('a page is dated as a person says it', () => {
  const now = new Date(2026, 11, 8, 15).getTime()
  const at = (month: number, day: number, year = 2026) => new Date(year, month, day, 9).getTime()
  expect(page_day(null, now)).toBeNull()
  expect(page_day(at(11, 8), now)).toBe('Today')
  expect(page_day(at(11, 7), now)).toBe('Yesterday')
  expect(page_day(at(11, 4), now)).toBe(
    new Date(at(11, 4)).toLocaleDateString(undefined, { weekday: 'long' }),
  )
  expect(page_day(at(10, 20), now)).toBe(
    new Date(at(10, 20)).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
  )
  expect(page_day(at(10, 20, 2025), now)).toContain('2025')
})

// A stand-in for the editor: its pages, the page in front, and the session listener.
function editor_fake(ids: string[], front: string) {
  const listeners: (() => void)[] = []
  const editor = {
    current: front,
    getPages: () => ids.map((id, n) => page(id, `a${n + 1}`)),
    getCurrentPageId: () => editor.current,
    setCurrentPage: (id: string) => {
      editor.current = id
      listeners.forEach((listen) => listen())
    },
    // Turning away from a page deleted in front is seen in the browser, with a real editor.
    sideEffects: {
      registerBeforeDeleteHandler: () => () => {},
      registerAfterDeleteHandler: () => () => {},
    },
    store: {
      listen: (listen: () => void) => {
        listeners.push(listen)
        return () => listeners.splice(listeners.indexOf(listen), 1)
      },
    },
  }
  return editor
}

test('each device keeps its own page, and a page kept that is gone opens the newest', () => {
  const kept = new Map<string, string>()
  const storage = () => ({
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  })
  const editor = editor_fake(['page:a', 'page:b', 'page:c'], 'page:a')
  const stop = page_opening_install(editor as never, 'board', null, storage)
  expect(editor.current).toBe('page:c')
  editor.setCurrentPage('page:b')
  stop()
  editor.setCurrentPage('page:a')
  expect(kept.get('tldraw-sync.page.board')).toBe('page:b')

  const again = editor_fake(['page:a', 'page:b', 'page:c'], 'page:a')
  page_opening_install(again as never, 'board', null, storage)()
  expect(again.current).toBe('page:b')
  const lost = editor_fake(['page:a'], 'page:a')
  page_opening_install(lost as never, 'board', null, () => null)()
  expect(lost.current).toBe('page:a')
})

// A device whose page is deleted turns to the page before it, or after the first; the only page
// of a board is never deleted, so it has none beside it.
test('a page deleted in front gives way to the page before it', () => {
  const pads = [page('page:a', 'a1'), page('page:b', 'a2'), page('page:c', 'a3')]
  const listed = pages_listed(pads, null)
  expect(page_beside(listed, 'page:c')).toBe('page:b')
  expect(page_beside(listed, 'page:b')).toBe('page:a')
  expect(page_beside(listed, 'page:a')).toBe('page:b')
  expect(page_beside(listed, 'page:x')).toBeNull()
  expect(page_beside(listed.slice(0, 1), 'page:a')).toBeNull()
})
