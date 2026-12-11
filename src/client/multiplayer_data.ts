// Client-side data hooks and fetch helpers for board-scoped multiplayer.
// Polls only while the multiplayer flag is on and the page is visible.

import { useCallback, useEffect, useState } from 'react'
import { page_write } from './page_generation'
import {
  path_multiplayer,
  type GuestDraftView,
  type GuestListed,
  type KnockListed,
  type PeopleMessage,
} from '../shared/multiplayer'

export type MeState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'none' }
  | { readonly kind: 'revoked' }
  | { readonly kind: 'owner'; readonly owner_name: string }
  | {
      readonly kind: 'guest'
      readonly guest: { readonly id: string; readonly board: string; readonly name: string }
      readonly board_name: string
      readonly owner_name: string
    }

export type InviteInfo = {
  readonly code: string
  readonly url: string
  readonly expires_ms: number
}

export type BoardMultiplayerState = {
  readonly owner_name: string
  readonly messages: readonly PeopleMessage[]
  readonly drafts: readonly GuestDraftView[]
  readonly guests: readonly GuestListed[]
  readonly knocks: readonly KnockListed[]
  readonly guest_shapes_count: number
  readonly revoked: boolean
}

type PostResult<T> = { ok: true; data: T } | { ok: false; error: string }

const empty_state: BoardMultiplayerState = {
  owner_name: 'Host',
  messages: [],
  drafts: [],
  guests: [],
  knocks: [],
  guest_shapes_count: 0,
  revoked: false,
}

async function json_post<T>(path: string, body: unknown): Promise<PostResult<T>> {
  try {
    const res = await page_write(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const payload = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok) {
      const msg = typeof payload?.message === 'string' ? payload.message : 'Request failed.'
      return { ok: false, error: msg }
    }
    return { ok: true, data: payload as T }
  } catch {
    return { ok: false, error: 'Could not reach the computer.' }
  }
}

export function use_multiplayer_me(enabled: boolean): MeState {
  const [state, set_state] = useState<MeState>({ kind: 'loading' })
  const [ready, set_ready] = useState(false)

  useEffect(() => {
    if (!enabled) {
      set_ready(false)
      set_state({ kind: 'none' })
      return
    }
    let alive = true
    const finish = (next: MeState) => {
      if (!alive) return
      set_state(next)
      set_ready(true)
    }
    const load = async () => {
      try {
        const res = await fetch(`${path_multiplayer}/me`, { cache: 'no-store' })
        if (res.status === 401) return finish({ kind: 'revoked' })
        if (!res.ok) return finish({ kind: 'none' })
        const data = (await res.json()) as Record<string, unknown>
        if (data.role === 'guest' && data.guest) {
          return finish({
            kind: 'guest',
            guest: data.guest as { id: string; board: string; name: string },
            board_name: String(data.board_name ?? 'Board'),
            owner_name: String(data.owner_name ?? 'Host'),
          })
        }
        finish({ kind: 'owner', owner_name: String(data.owner_name ?? '') })
      } catch {
        finish({ kind: 'none' })
      }
    }
    void load()
    return () => {
      alive = false
    }
  }, [enabled])

  return enabled && !ready ? { kind: 'loading' } : state
}

export function use_profile_name(enabled: boolean) {
  const [name, set_name] = useState<string>('')
  const [loaded, set_loaded] = useState(false)

  useEffect(() => {
    if (!enabled) return
    let alive = true
    void fetch(`${path_multiplayer}/name`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { name?: string } | null) => {
        if (!alive) return
        set_name(typeof data?.name === 'string' ? data.name : '')
        set_loaded(true)
      })
      .catch(() => {
        if (alive) set_loaded(true)
      })
    return () => {
      alive = false
    }
  }, [enabled])

  const save = useCallback(async (next: string): Promise<string | null> => {
    const out = await json_post<{ name: string }>(`${path_multiplayer}/name`, { name: next })
    if (!out.ok) return out.error
    return null
  }, [])

  return { name, loaded, save }
}

function use_mp_poll(session: string, enabled: boolean) {
  const [state, set_state] = useState<BoardMultiplayerState>(empty_state)
  const refresh = useCallback(async () => {
    if (!enabled) return
    try {
      const res = await fetch(`${path_multiplayer}/chat?session=${session}`, { cache: 'no-store' })
      if (res.status === 401 || res.status === 403) {
        return set_state((prev) => ({ ...prev, revoked: true }))
      }
      if (!res.ok) return
      const data = (await res.json()) as Partial<BoardMultiplayerState>
      set_state({
        owner_name: data.owner_name ?? 'Host',
        messages: data.messages ?? [],
        drafts: data.drafts ?? [],
        guests: data.guests ?? [],
        knocks: data.knocks ?? [],
        guest_shapes_count: data.guest_shapes_count ?? 0,
        revoked: false,
      })
    } catch {
      // Quiet retry on next poll tick.
    }
  }, [session, enabled])

  useEffect(() => {
    if (!enabled) return
    void refresh()
    const timer = window.setInterval(() => {
      if (window.document.visibilityState === 'visible') void refresh()
    }, 1500)
    return () => window.clearInterval(timer)
  }, [enabled, refresh])

  return { state, refresh }
}

function use_mp_draft_actions(session: string, refresh: () => Promise<void>) {
  const post_people = useCallback(
    async (text: string): Promise<string | null> => {
      const out = await json_post(`${path_multiplayer}/chat?session=${session}`, { text })
      if (!out.ok) return out.error
      void refresh()
      return null
    },
    [session, refresh],
  )
  const submit_draft = useCallback(
    async (text: string, shape_ids: readonly string[], agent: string | null) => {
      const body = { text, shape_ids, ...(agent ? { agent } : {}) }
      const out = await json_post(`${path_multiplayer}/draft?session=${session}`, body)
      if (!out.ok) return out.error
      void refresh()
      return null
    },
    [session, refresh],
  )
  const cancel_draft = useCallback(
    async (draft_id: string) => {
      await json_post(`${path_multiplayer}/draft/cancel?session=${session}`, { draft_id })
      void refresh()
    },
    [session, refresh],
  )
  const decide_draft = useCallback(
    async (
      draft_id: string,
      bundle_hash: string,
      action: 'accept' | 'dismiss',
      edited_text?: string,
    ): Promise<string | null> => {
      const payload = {
        draft_id,
        bundle_hash,
        action,
        ...(edited_text !== undefined ? { edited_text } : {}),
      }
      const out = await json_post(`${path_multiplayer}/draft/decide?session=${session}`, payload)
      if (!out.ok) return out.error
      void refresh()
      return null
    },
    [session, refresh],
  )
  return { post_people, submit_draft, cancel_draft, decide_draft }
}

export function use_board_multiplayer(session: string, enabled: boolean) {
  const { state, refresh } = use_mp_poll(session, enabled)
  const [invite, set_invite] = useState<InviteInfo | null>(null)
  const [error, set_error] = useState<string | null>(null)
  const draft_actions = use_mp_draft_actions(session, refresh)

  const run_room = useCallback(
    async (path: string, body: unknown) => {
      set_error(null)
      const out = await json_post(path, body)
      if (!out.ok) set_error(out.error)
      void refresh()
    },
    [refresh],
  )

  const invite_create = useCallback(async () => {
    set_error(null)
    const out = await json_post<InviteInfo>(`${path_multiplayer}/invite?session=${session}`, {})
    if (!out.ok) return set_error(out.error)
    set_invite(out.data)
    void refresh()
  }, [session, refresh])

  const admit = useCallback(
    (knock_id: string) => run_room(`${path_multiplayer}/admit?session=${session}`, { knock_id }),
    [session, run_room],
  )
  const deny = useCallback(
    (knock_id: string) => run_room(`${path_multiplayer}/deny?session=${session}`, { knock_id }),
    [session, run_room],
  )
  const kick = useCallback(
    (guest_id: string) => run_room(`${path_multiplayer}/kick?session=${session}`, { guest_id }),
    [session, run_room],
  )
  const end_room = useCallback(async () => {
    await run_room(`${path_multiplayer}/kick?session=${session}`, { all: true })
    set_invite(null)
  }, [session, run_room])

  return {
    state,
    invite,
    error,
    refresh,
    invite_create,
    admit,
    deny,
    kick,
    end_room,
    ...draft_actions,
  }
}

export async function invite_info_fetch(code: string) {
  const res = await fetch(`${path_multiplayer}/invite-info?code=${encodeURIComponent(code)}`, {
    cache: 'no-store',
  })
  if (!res.ok) return null
  return (await res.json()) as { board: string; board_name: string; owner_name: string }
}

export async function guest_knock_send(code: string, name: string) {
  return json_post<{ id: string; secret: string; board: string; name: string }>(
    `${path_multiplayer}/knock`,
    { code, name },
  )
}

export async function guest_knock_poll(id: string, secret: string) {
  return json_post<{ state: 'waiting' | 'denied' | 'admitted'; board_url?: string }>(
    `${path_multiplayer}/knock/poll`,
    { id, secret },
  )
}
