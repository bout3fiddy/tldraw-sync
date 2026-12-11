// Whether a newer release is out for this Mac, and the press that updates it (server
// http_update.ts). While it updates the board stops and starts again on the new version; the
// page asks until the board answers with that version, then loads it.

import { useCallback, useEffect, useState } from 'react'
import { page_write } from './page_generation'

export type UpdateState = 'idle' | 'updating' | 'done' | 'failed'
export type Update = {
  readonly version: string
  readonly latest: string | null
  readonly refused: string | null
  readonly state: UpdateState
  readonly from: string | null
  readonly words: string | null
}

const path_update = '/api/update'
const request_timeout_ms = 15_000

// While the board restarts it does not answer for some seconds: asked again this often.
const updating_ask_ms = 2_000

const states: readonly UpdateState[] = ['idle', 'updating', 'done', 'failed']

function update_parse(value: Partial<Update> | null): Update | null {
  const whole =
    value !== null &&
    typeof value.version === 'string' &&
    (value.latest === null || typeof value.latest === 'string') &&
    (value.refused === null || typeof value.refused === 'string') &&
    states.includes(value.state as UpdateState)
  return whole ? ({ from: null, words: null, ...value } as Update) : null
}

export async function update_read(): Promise<Update | null> {
  try {
    const signal = AbortSignal.timeout(request_timeout_ms)
    const response = await fetch(path_update, { cache: 'no-store', signal })
    return response.ok ? update_parse((await response.json()) as Partial<Update>) : null
  } catch {
    return null
  }
}

// The answer's own words when the Mac refuses; null when the update has started.
async function update_start(): Promise<string | null> {
  try {
    const signal = AbortSignal.timeout(request_timeout_ms)
    const response = await page_write(path_update, { method: 'POST', signal })

    if (response.ok) return null

    const said = (await response.json().catch(() => null)) as { message?: unknown } | null
    return typeof said?.message === 'string' ? said.message : 'Not updated.'
  } catch {
    return 'Not updated: the computer did not answer.'
  }
}

// A newer release that this Mac can take: something waits on the person.
export function update_waits(update: Update | null): boolean {
  if (update === null || update.latest === null || update.refused !== null) return false

  return update.latest !== update.version && update.state !== 'updating'
}

// What Settings shows of updating, and the press that starts it. Once updating, it asks until
// the board answers on another version, then loads the page anew, the new version's.
export function use_update() {
  const [update, update_set] = useState<Update | null>(null)
  const [refusal, refusal_set] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void update_read().then((read) => {
      if (live) update_set(read)
    })
    return () => {
      live = false
    }
  }, [])

  const updating = update?.state === 'updating'
  const before = update?.version ?? null

  useEffect(() => {
    if (!updating || before === null) return

    const timer = window.setInterval(() => {
      void update_read().then((read) => {
        if (read === null) return

        if (read.version !== before) window.location.reload()
        else update_set(read)
      })
    }, updating_ask_ms)
    return () => window.clearInterval(timer)
  }, [updating, before])

  const start = useCallback(async () => {
    refusal_set(null)
    const said = await update_start()

    if (said !== null) {
      refusal_set(said)
      return
    }

    const read = await update_read()
    update_set((now) => read ?? (now === null ? now : { ...now, state: 'updating' }))
  }, [])
  return { update, refusal, start }
}

// Whether a dot on Settings says an update waits: asked once as the page opens.
export function use_update_waiting(): boolean {
  const [waits, waits_set] = useState(false)
  useEffect(() => {
    let live = true
    void update_read().then((read) => {
      if (live) waits_set(update_waits(read))
    })
    return () => {
      live = false
    }
  }, [])
  return waits
}
