// One bounded status request at a time. Losing the connection preserves the last known state.
import { useEffect, useState } from 'react'
import { board_query } from '../shared/board_session'
import { chat_poll_interval_ms, path_status } from '../shared/constants'

const request_timeout_ms = 5000

export function use_linked(session: string): boolean {
  const [linked, linked_set] = useState(false)
  useEffect(() => {
    let stopped = false
    let timer = 0
    const poll = async () => {
      try {
        if (!document.hidden) {
          const response = await fetch(`${path_status}?${board_query(session)}`, {
            redirect: 'error',
            cache: 'no-store',
            signal: AbortSignal.timeout(request_timeout_ms),
          })
          const status = response.ok ? await response.json() : null

          if (!stopped && status?.session === session && typeof status.linked === 'boolean') {
            linked_set(status.linked)
          }
        }
      } catch {
        // Retry at the ordinary polling interval when the Mac is back.
      }

      if (!stopped) timer = window.setTimeout(() => void poll(), chat_poll_interval_ms)
    }
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [session])
  return linked
}
