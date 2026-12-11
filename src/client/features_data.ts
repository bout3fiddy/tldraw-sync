// Which flagged features this computer has on (shared/features.ts), for the page to show or
// leave out. Asked of the computer as the page opens and whenever it is looked at again, so a
// switch made while it lay open holds at the next look. Until the computer has answered, none
// is known: a feature's row or button is left out, since one that came and went would be worse
// than one that came late. A computer that does not answer leaves the build's own say.

import { useSyncExternalStore } from 'react'
import { assert } from '../shared/assert'
import { feature_names, features_now, type FeaturesNow } from '../shared/features'

const path_features = '/api/features'
const request_timeout_ms = 15_000

let known: FeaturesNow | null = null
const listeners = new Set<() => void>()

function features_parse(value: unknown): FeaturesNow | null {
  const said = (value as { features?: Record<string, unknown> } | null)?.features

  if (said === null || typeof said !== 'object') return null

  const now = { ...features_now({}) }

  for (const name of feature_names) {
    if (typeof said[name] === 'boolean') now[name] = said[name]
  }

  assert(Object.keys(now).length === feature_names.length, 'every feature is known')
  return now
}

async function features_read(): Promise<void> {
  let read: FeaturesNow | null = null

  try {
    const signal = AbortSignal.timeout(request_timeout_ms)
    const response = await fetch(path_features, { cache: 'no-store', signal })
    read = response.ok ? features_parse(await response.json()) : null
  } catch {
    read = null
  }

  // What was known stands when the computer does not answer; the build's say, when none was.
  const next = read ?? known ?? features_now({})
  const same = known !== null && feature_names.every((name) => known?.[name] === next[name])

  if (same) return

  known = next

  for (const listener of listeners) listener()
}

const looked = () => {
  if (window.document.visibilityState === 'visible') void features_read()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)

  if (listeners.size === 1) {
    window.document.addEventListener('visibilitychange', looked)
    void features_read()
  }

  return () => {
    listeners.delete(listener)

    if (listeners.size === 0) window.document.removeEventListener('visibilitychange', looked)
  }
}

// The flagged features that are on, or null until the computer has said.
export function use_features(): FeaturesNow | null {
  return useSyncExternalStore(subscribe, () => known)
}
