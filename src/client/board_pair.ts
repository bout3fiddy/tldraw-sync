import { useEffect, useState } from 'react'
import { board_draw_path, board_query } from '../shared/board_session'
import { credential_pattern, whiteboard_path } from '../shared/whiteboard'
import { page_write } from './page_generation'

// Storage is scoped by browser origin (including port), not by a host name or board id.
const device_slot = 'board.pair.browser'
const board_slot = (session: string) => `board.pair.${session}`
const changed = 'board-pairing-changed'
let visit: { session: string | null; token: string | null } | null = null
let enrolling = false
let attempt = 0
let notice = ''

function valid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 64 && credential_pattern.test(value)
}

function stored(slot: string): string | null {
  try {
    return localStorage.getItem(slot)
  } catch {
    return null
  }
}

function device(): string | null {
  const value = visit?.session === null ? visit.token : stored(device_slot)
  return valid(value) ? value : null
}

export function remembered(session: string): string | null {
  if (visit && (visit.session === null || visit.session === session)) return visit.token

  const wide = device()

  if (wide !== null) return wide

  const slot = board_slot(session)
  const migrated = stored(device_slot) === null ? stored(`${slot}.migrated`) : null
  const legacy = stored(slot) ?? migrated
  return valid(legacy) ? legacy : null
}

function migrate(session: string) {
  const slot = board_slot(session)

  try {
    const legacy = sessionStorage.getItem(slot)
    sessionStorage.removeItem(slot)

    if (valid(legacy) && stored(device_slot) === null && stored(slot) === null) {
      localStorage.setItem(`${slot}.migrated`, legacy)
    }
  } catch {
    // A tab token without readable shared state cannot prove it wasn't forgotten.
  }
}

function remember(session: string | null, token: string) {
  try {
    localStorage.setItem(session === null ? device_slot : board_slot(session), token)
    visit = null
  } catch {
    visit = { session, token }
    notice = 'Paired for this tab only. Browser storage is unavailable.'
  }
}

function post(action: 'enroll' | 'forget', session: string, token: string) {
  return page_write(`${whiteboard_path}${action}?${board_query(session)}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
}

async function enroll(session: string, code: string, serial: number) {
  const prior = stored(device_slot)
  enrolling = true
  notice = ''

  try {
    const response = await post('enroll', session, code)
    const result = await response.json()

    if (serial !== attempt || stored(device_slot) !== prior) {
      if (response.ok && valid(result.token)) await post('forget', session, result.token)

      return
    }

    if (!response.ok || !valid(result.token)) {
      notice =
        response.status === 403
          ? 'Code expired or used. Reopen Pair iPad on the Mac.'
          : response.status === 409
            ? 'This Mac has reached its paired browser limit.'
            : 'Could not pair. Reopen the board on the Mac and retry.'
      return
    }

    const previous = device()
    remember(null, result.token)

    if (previous !== null && !(await post('forget', session, previous)).ok) {
      notice = 'Paired, but the Mac could not retire the previous credential.'
    }
  } catch {
    notice = 'Could not confirm pairing. Check the connection to the Mac.'
  } finally {
    if (serial === attempt) enrolling = false

    window.dispatchEvent(new Event(changed))
  }
}

// Consume and scrub the fragment before rendering. Old #pair links only populate a board slot.
export function pair_arrival(session: string): void {
  if (location.pathname !== '/draw' && location.pathname !== board_draw_path(session)) return

  const params = new URLSearchParams(location.hash.slice(1))
  const code = params.get('enroll')
  const legacy = params.get('pair')

  if (code === null && legacy === null) return

  history.replaceState(history.state, '', location.pathname + location.search)

  if (valid(code) && !enrolling) void enroll(session, code, ++attempt)
  else if (code === null && valid(legacy)) remember(session, legacy)
}

function erase(store: Storage, prefixes: string[]) {

  // Never clear unrelated site data. Walk backwards so deletion doesn't skip a neighbor.
  for (let i = store.length - 1; i >= 0; i--) {
    const name = store.key(i)

    if (name && name !== device_slot && prefixes.some((prefix) => name.startsWith(prefix))) {
      store.removeItem(name)
    }
  }
}

function reset_visit() {
  attempt++
  enrolling = false
  notice = ''
  visit = null

  try {
    erase(sessionStorage, ['board.pair.', 'tldraw-sync.notify.'])
  } catch {
    // Restricted tab storage cannot be read for migration either.
  }
}

export function use_pair_token(session: string) {
  const [token, setToken] = useState(() => remembered(session))
  const [message, setMessage] = useState(notice)
  useEffect(() => {
    const refresh = () => {
      setToken(remembered(session))
      setMessage(notice)
    }
    const arrive = () => {
      pair_arrival(session)
      refresh()
    }
    const storage = (event: StorageEvent) => {
      if (event.key !== null && !event.key.startsWith('board.pair.')) return

      if (event.key === device_slot || event.key === null) reset_visit()

      refresh()
    }
    migrate(session)
    arrive()
    window.addEventListener('storage', storage)
    window.addEventListener('pageshow', refresh)
    window.addEventListener('hashchange', arrive)
    window.addEventListener(changed, refresh)
    return () => {
      window.removeEventListener('storage', storage)
      window.removeEventListener('pageshow', refresh)
      window.removeEventListener('hashchange', arrive)
      window.removeEventListener(changed, refresh)
    }
  }, [session])

  return { token, message }
}
