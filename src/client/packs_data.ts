// What a board's Packs sheet reads from the computer and asks of it: the packs there are, the
// list read again, a pack fetched, a pack given to the board or taken back. Every answer is
// the packs as the board then has them, or the computer's own words for why not.

import { assert } from '../shared/assert'
import type { PackShown } from '../shared/pack'
import { page_write } from './page_generation'

export type Packs = { readonly packs: readonly PackShown[]; readonly checked_ms: number | null }

// Fetching a pack asks GitHub, behind a reading of the list that may be under way: it is
// given longer than both may take on the computer (packs.ts bounds each git call).
const request_timeout_ms = 240_000
const unanswered = 'The computer did not answer.'

type Answer = Promise<Packs | string>

async function ask(pathname: string, session: string, body: object | null): Answer {
  assert(pathname.startsWith('/api/packs'), 'packs are asked of this computer')
  const address = `${pathname}?session=${encodeURIComponent(session)}`
  const signal = AbortSignal.timeout(request_timeout_ms)

  try {
    const response = await (body === null
      ? fetch(address, { cache: 'no-store', signal })
      : page_write(address, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        }))
    const said = (await response.json().catch(() => null)) as Partial<Packs> | null

    if (response.ok && Array.isArray(said?.packs)) return said as Packs

    const message = (said as { message?: unknown } | null)?.message
    return typeof message === 'string' ? message : unanswered
  } catch {
    return unanswered
  }
}

export const packs_read = (session: string) => ask('/api/packs', session, null)
export const packs_check = (session: string) => ask('/api/packs/check', session, {})
export const pack_get = (session: string, name: string) => ask('/api/packs/get', session, { name })
export const pack_give = (session: string, name: string, on: boolean) =>
  ask('/api/packs', session, { name, on })
