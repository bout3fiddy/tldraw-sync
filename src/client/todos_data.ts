// The client's live view of the shared to-do store (`/api/todos`). Uses a single shared
// long-poll loop while mounted and `todos` is switched on, so Home and Project pages stay in
// sync across iPad, phone, and Mac. Never polls when the `todos` flag is off.

import { useEffect, useSyncExternalStore } from 'react'
import { path_todos, todos_state_valid, type TodoItem, type TodoState } from '../shared/todos'
import { page_write } from './page_generation'

export type TodosSnapshot = {
  readonly state: TodoState | null
  readonly loaded: boolean
  readonly offline: boolean
  readonly closed: boolean
}

const request_timeout_ms = 15_000
const retry_delay_ms = 3_000

let snapshot: TodosSnapshot = { state: null, loaded: false, offline: false, closed: false }
const listeners = new Set<() => void>()
let active_subscribers = 0
let controller: AbortController | null = null
let loop_token = 0

function publish(next: TodosSnapshot): void {
  snapshot = next
  for (const listener of listeners) listener()
}

function state_parse(raw: unknown): TodoState | null {
  return todos_state_valid(raw) ? raw : null
}

async function poll_loop(token: number): Promise<void> {
  while (token === loop_token && active_subscribers > 0) {
    const abort = new AbortController()
    controller = abort
    const since =
      snapshot.state !== null && !snapshot.offline ? `?since=${snapshot.state.version}` : ''
    try {
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(request_timeout_ms)])
      const response = await fetch(`${path_todos}${since}`, { cache: 'no-store', signal })
      if (token !== loop_token) return
      if (response.status === 404) {
        publish({ state: null, loaded: true, offline: false, closed: true })
        return
      }
      if (!response.ok) {
        publish({ ...snapshot, loaded: true, offline: true, closed: false })
        await delay(retry_delay_ms, abort.signal)
        continue
      }
      const body = (await response.json()) as Record<string, unknown>
      if (body.unchanged === true) {
        if (snapshot.offline) publish({ ...snapshot, offline: false })
        continue
      }
      const parsed = state_parse(body)
      if (parsed !== null) {
        publish({ state: parsed, loaded: true, offline: false, closed: false })
      }
    } catch {
      if (token !== loop_token) return
      if (abort.signal.aborted) continue
      publish({ ...snapshot, loaded: true, offline: true, closed: false })
      await delay(retry_delay_ms, abort.signal)
    }
  }
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', done)
      resolve()
    }, ms)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

function restart_poll(): void {
  loop_token += 1
  controller?.abort()
  controller = null
  if (active_subscribers > 0) void poll_loop(loop_token)
}

const on_visible = () => {
  if (window.document.visibilityState === 'visible' && active_subscribers > 0) {
    restart_poll()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function use_todos(enabled: boolean): TodosSnapshot & { readonly retry: () => void } {
  const current = useSyncExternalStore(subscribe, () => snapshot)
  useEffect(() => {
    if (!enabled) return
    active_subscribers += 1
    if (active_subscribers === 1) {
      window.document.addEventListener('visibilitychange', on_visible)
      restart_poll()
    }
    return () => {
      active_subscribers -= 1
      if (active_subscribers === 0) {
        window.document.removeEventListener('visibilitychange', on_visible)
        loop_token += 1
        controller?.abort()
        controller = null
      }
    }
  }, [enabled])
  return { ...current, retry: restart_poll }
}

type MutationResult =
  | { readonly ok: true; readonly item?: TodoItem; readonly offer_mute?: boolean }
  | { readonly ok: false; readonly message: string }

async function post_action(payload: Record<string, unknown>): Promise<MutationResult> {
  try {
    const response = await page_write(path_todos, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(request_timeout_ms),
    })
    const body = (await response.json()) as {
      state?: unknown
      item?: TodoItem
      offer_mute?: boolean
      message?: string
    }
    if (!response.ok) {
      return { ok: false, message: body.message ?? 'Could not save that change.' }
    }
    const parsed = state_parse(body.state)
    if (parsed !== null) {
      publish({ state: parsed, loaded: true, offline: false, closed: false })
      // Wake the long-poll with the new version.
      restart_poll()
    }
    return { ok: true, item: body.item, offer_mute: body.offer_mute === true }
  } catch {
    publish({ ...snapshot, loaded: true, offline: true, closed: false })
    return { ok: false, message: 'Could not reach your Mac.' }
  }
}

export const todo_add = (input: {
  title: string
  note?: string | null
  due_date?: string | null
  project?: string | null
}) => post_action({ action: 'add', ...input })

export const todo_keep = (id: string) => post_action({ action: 'keep', id })

export const todo_skip = (id: string) => post_action({ action: 'skip', id })

export const todo_delete = (id: string) => post_action({ action: 'delete', id })

export const todo_update = (patch: {
  id: string
  status?: 'open' | 'done'
  title?: string
  note?: string | null
  due_date?: string | null
  project?: string | null
}) => post_action({ action: 'update', ...patch })

export const todo_mute_board = (board: string, muted: boolean) =>
  post_action({ action: 'mute_board', board, muted })
