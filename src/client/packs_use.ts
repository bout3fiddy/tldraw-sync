// The packs as a page shows them, kept up with the computer: read at once from what it keeps,
// then again once it has read the list, and after each thing asked of it.

import { useEffect, useState } from 'react'
import type { PackShown } from '../shared/pack'
import * as data from './packs_data'

// The packs; whether the list is still being read; which pack is being fetched or removed; and
// what the computer last said went wrong, with the pack it was about, or null for the list.
export type PacksSeen = {
  readonly packs: readonly PackShown[] | null
  readonly checking: boolean
  readonly busy: string | null
  readonly failed: { readonly name: string | null; readonly said: string } | null
}

export type PacksAsked = {
  readonly seen: PacksSeen
  readonly give: (name: string, on: boolean) => void
  readonly get: (name: string) => void
  readonly remove: (name: string) => void
}

// `session` is the board whose packs these are, or null for the computer's alone. On a board,
// a pack got is given to that board at once: it was asked for there.
export function use_packs(session: string | null): PacksAsked {
  const [seen, seen_set] = useState<PacksSeen>({
    packs: null,
    checking: true,
    busy: null,
    failed: null,
  })

  // An answer changes what is shown, and never whether work is under way: only the work
  // itself ends that.
  const taken = (name: string | null, answer: data.Packs | string): boolean => {
    seen_set((was) =>
      typeof answer === 'string'
        ? { ...was, failed: { name, said: answer } }
        : { ...was, packs: answer.packs, failed: null },
    )
    return typeof answer !== 'string'
  }

  useEffect(() => {
    let stopped = false
    void data.packs_read(session).then(async (kept) => {
      if (!stopped) taken(null, kept)

      const checked = await data.packs_check(session)

      if (stopped) return

      taken(null, checked)
      seen_set((was) => ({ ...was, checking: false }))
    })
    return () => {
      stopped = true
    }
  }, [session])

  const worked = async (name: string, work: () => Promise<void>) => {
    seen_set((was) => ({ ...was, busy: name, failed: null }))
    await work()
    seen_set((was) => ({ ...was, busy: null }))
  }
  const give = (name: string, on: boolean) => {
    if (session !== null) void data.pack_give(session, name, on).then((said) => taken(name, said))
  }
  const get = (name: string) =>
    void worked(name, async () => {
      const got = taken(name, await data.pack_get(session, name))

      if (got && session !== null) taken(name, await data.pack_give(session, name, true))
    })
  const remove = (name: string) =>
    void worked(name, async () => void taken(name, await data.pack_remove(session, name)))
  return { seen, give, get, remove }
}
