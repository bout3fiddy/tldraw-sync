import { useCallback, useEffect, useRef, useState } from 'react'
import { board_draw_path } from '../shared/board_session'
import { credential_pattern } from '../shared/whiteboard'
import { draft_key } from './chat_delivery'

const key = (session: string) => `board.pair.${session}`
const migrated = (session: string) => `${key(session)}.migrated`
let visit: { session: string; token: string | null } | null = null

function valid(value: string | null): string | null {
  return value?.length === 64 && credential_pattern.test(value) ? value : null
}

// Consume the old tab slot once. A migration can race a scan or forget in another tab, so it
// never writes the authoritative slot. Even an empty authoritative slot supersedes migration.
function migrate(session: string) {
  try {
    const legacy = valid(sessionStorage.getItem(key(session)))
    sessionStorage.removeItem(key(session))

    if (legacy === null || localStorage.getItem(key(session)) !== null) return

    localStorage.setItem(migrated(session), legacy)

    if (localStorage.getItem(key(session)) !== null) localStorage.removeItem(migrated(session))
  } catch {
    // Without readable shared state an old tab cannot prove its pairing wasn't forgotten.
  }
}

function remembered(session: string): string | null {
  if (visit?.session === session) return visit.token

  try {
    return valid(localStorage.getItem(key(session)) ?? localStorage.getItem(migrated(session)))
  } catch {
    return null
  }
}

// Scrub before mounting, including invalid or empty pair fragments. Never persist the URL.
export function pair_arrival(session: string): void {
  if (location.pathname !== '/draw' && location.pathname !== board_draw_path(session)) return

  const token = new URLSearchParams(location.hash.slice(1)).get('pair')

  if (token === null) return

  history.replaceState(history.state, '', location.pathname + location.search)

  if (!valid(token)) return

  try {
    localStorage.setItem(key(session), token)
    localStorage.removeItem(migrated(session))
    visit = null
  } catch {
    visit = { session, token }
  }
}

function clear_saved(session: string): boolean {
  let cleared = true

  try {
    localStorage.setItem(key(session), '')
  } catch {

    // A read-only or full store may still permit deletion. Do not claim durable success if
    // it cannot also keep the marker that suppresses stale copies in old tabs.
    try {
      localStorage.removeItem(key(session))
    } catch {
      // The caller reports the storage failure and drops access in all reachable tabs.
    }

    cleared = false
  }

  try {
    localStorage.removeItem(migrated(session))
    localStorage.removeItem(draft_key(session))
    sessionStorage.removeItem(key(session))
  } catch {
    cleared = false
  }

  return cleared
}

function discard_legacy(session: string) {
  try {
    sessionStorage.removeItem(key(session))
  } catch {
    // The shared forget marker also covers old or inaccessible tabs.
  }
}

function peer_open(session: string) {
  try {
    return new BroadcastChannel(key(session))
  } catch {

    // Restricted profiles and older browsers may only have storage notifications.
    return null
  }
}

export function use_pair_token(session: string) {
  const [token, setToken] = useState(() => remembered(session))
  const channel = useRef<BroadcastChannel | null>(null)
  useEffect(() => {
    if (visit?.session !== session) visit = null

    migrate(session)
    const refresh = () => setToken(remembered(session))
    const arrive = () => {
      pair_arrival(session)
      refresh()
    }
    const changed = (event: StorageEvent) => {
      if (event.key !== null && ![key(session), migrated(session)].includes(event.key)) return

      discard_legacy(session)
      visit = null
      refresh()
    }
    const peer = peer_open(session)
    channel.current = peer

    // No credential travels in a notification. This also reaches visit-only peers when shared
    // storage is unavailable. Never adopt a token out of an event's possibly stale newValue.
    if (peer) {
      peer.onmessage = (event) => {
        discard_legacy(session)
        visit = event.data === 'storage-failed' ? { session, token: null } : null
        refresh()
      }
    }

    arrive()
    window.addEventListener('hashchange', arrive)
    window.addEventListener('pageshow', refresh)
    window.addEventListener('storage', changed)
    return () => {
      peer?.close()
      channel.current = null
      window.removeEventListener('hashchange', arrive)
      window.removeEventListener('pageshow', refresh)
      window.removeEventListener('storage', changed)
    }
  }, [session])

  const forget = useCallback(() => {
    visit = { session, token: null }
    setToken(null)
    const cleared = clear_saved(session)
    channel.current?.postMessage(cleared ? 'forget' : 'storage-failed')

    return cleared
  }, [session])
  return { token, forget }
}
