// Whether this page has the board, as its people should be told. A connection that drops and
// is back within a moment (a tab brought forward again, a Wi-Fi roam) was never lost to the
// person: nothing they did failed, and a notice shown for it only flashes. So the page says
// it is offline once the connection has stayed down for a moment, and says it is online
// again at once.

import { useEffect, useState } from 'react'

export const offline_settle_ms = 1200

export function use_steady_online(connected: boolean): boolean {
  const [lost, lost_set] = useState(!connected)
  useEffect(() => {
    if (connected) return lost_set(false)

    const timer = window.setTimeout(() => lost_set(true), offline_settle_ms)
    return () => window.clearTimeout(timer)
  }, [connected])
  return connected || !lost
}
