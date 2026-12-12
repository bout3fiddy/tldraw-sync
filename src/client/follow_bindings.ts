// Glue between the live-follow hub (`follow_client.ts`) and the app's screens: board/place
// navigation, canvas page turns, localStorage pre-hydration, and remote read/draft sync.

import { useEffect, useRef } from 'react'
import type { Editor, TLPageId } from 'tldraw'
import { member_label_valid } from '../shared/board_member'
import type { Role } from '../shared/constants'
import { follow_place_name_valid, type FollowPlace } from '../shared/follow_state'
import { page_id_pattern } from '../shared/take'
import { page_key } from './board_pages'
import { chat_open_keep, chat_open_stored } from './chat_drawer'
import {
  chat_lane_keep,
  draft_remote_apply,
  lane_stored,
  reads_ahead,
  reads_merge_remote,
  reads_stored,
} from './chat_state'
import { follow_hub, follow_reads_changed } from './follow_client'
import type { Place } from './home_place'

function page_stored(session: string): string | null {
  try {
    const saved = window.localStorage.getItem(page_key(session))
    return saved !== null && page_id_pattern.test(saved) ? saved : null
  } catch {
    return null
  }
}

function page_store(session: string, page: string): void {
  try {
    window.localStorage.setItem(page_key(session), page)
  } catch {
    // Private browsing may refuse storage; live page updates still apply in memory.
  }
}

// Push one atomic place snapshot when the person chooses a board, carrying its local page, chat
// drawer state and lane so another device opens straight into the exact same spot.
export function follow_board_chosen(role: Role, session: string): void {
  if (!follow_hub.active()) return
  const page = page_stored(session)
  const raw_lane = lane_stored(session)
  const lane = raw_lane !== null && member_label_valid(raw_lane) ? raw_lane : null
  const chat_open = chat_open_stored(role)
  follow_hub.push_place({ board: session, place: null, page, chat_open, lane })
}

export function follow_place_chosen(to: Place): void {
  if (!follow_hub.active()) return
  follow_hub.push_place({ board: null, place: to, page: null, lane: null })
}

export function follow_page_turned(session: string, editor: Editor): void {
  if (!follow_hub.active()) return
  const page = editor.getCurrentPageId()
  if (page_id_pattern.test(page)) follow_hub.push_place({ board: session, page })
}

function prehydrate_place(role: Role, place: FollowPlace): void {
  chat_open_keep(role, place.chat_open)
  if (place.board === null) return
  if (place.page !== null) page_store(place.board, place.page)
  if (place.lane !== null) chat_lane_keep(place.board, place.lane)
}

// Push any existing local read marks that are ahead of the host so every device converges to the
// exact union of everything already read across all boards and lanes.
function seed_ahead_reads(
  boards: readonly string[],
  remote: Readonly<Record<string, import('../shared/follow_state').FollowReads>>,
): void {
  for (const board of boards) {
    const local = reads_stored(board)
    if (local.all !== null && reads_ahead(local, remote[board])) {
      follow_hub.push_read({ board, all: local.all, lanes: local.lanes })
    }
  }
}

// Single client-side gate for the `follow` feature flag: enables the hub, merges synced read marks
// and unsent drafts into local storage, and follows remote board/screen navigation live.
// Whether the page was opened from the Home Screen icon, which opens the page it was saved from
// (index.html), not one the person chose now: on 2026-12-12 an icon saved on one board opened
// there every time, and follow never took the person on to where they had left off.
function home_screen_opened(): boolean {
  const ios = (navigator as Navigator & { standalone?: boolean }).standalone === true
  return ios || window.matchMedia('(display-mode: standalone)').matches
}

export function use_follow_sync(
  role: Role,
  initial_board: string | null,
  enabled: boolean,
  boards: readonly string[],
  on_board: (id: string) => void,
  on_place: (to: Place) => void,
): void {
  const boards_ref = useRef(boards)
  boards_ref.current = boards
  const boards_key = boards.join(',')

  useEffect(() => {
    follow_hub.enable(enabled)
    return () => {
      if (enabled) follow_hub.enable(false)
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    const latest = follow_hub.latest()
    if (latest !== null && boards_ref.current.length > 0) {
      seed_ahead_reads(boards_ref.current, latest.reads)
    }
  }, [enabled, boards_key])

  useEffect(() => {
    if (!enabled) return
    const stop_reads = follow_hub.on_reads((reads) => {
      let changed = false
      for (const [board, marks] of Object.entries(reads)) {
        if (reads_merge_remote(board, marks)) changed = true
      }
      if (changed) follow_reads_changed()
      if (boards_ref.current.length > 0) seed_ahead_reads(boards_ref.current, reads)
    })
    const stop_drafts = follow_hub.on_draft(({ board, chat, text }, initial) => {
      draft_remote_apply(board, chat, text, initial)
    })
    const stop_place = follow_hub.on_place((place, initial) => {
      // On initial load, a bare stage root (`/`) picks up the last board, and so does a page
      // opened from the Home Screen icon; other explicit URLs (`/draw`, `/draw?at=settings`,
      // `/?in=<project>`, `/s/<id>`, `/s/<id>/draw`) stay put.
      const bare_stage =
        role === 'stage' && initial_board === null && window.location.search === ''
      if (initial && !bare_stage && !home_screen_opened()) return
      prehydrate_place(role, place)
      if (place.board !== null) {
        on_board(place.board)
        return
      }
      if (role === 'draw' && place.place !== null && follow_place_name_valid(place.place)) {
        on_place(place.place as Place)
      }
    })
    return () => {
      stop_reads()
      stop_drafts()
      stop_place()
    }
  }, [enabled, role, initial_board, on_board, on_place])
}

// Keep a mounted board editor's active page aligned with remote page turns.
export function use_follow_page(session: string, editor: Editor | null): void {
  useEffect(() => {
    if (editor === null) return
    const turn = (place: FollowPlace) => {
      if (place.board !== session || place.page === null) return
      const target = place.page as TLPageId
      if (editor.getPage(target) && editor.getCurrentPageId() !== target) {
        editor.setCurrentPage(target)
      }
    }
    const latest = follow_hub.latest()
    if (follow_hub.active() && latest !== null && latest.place.seq > 0) turn(latest.place)
    return follow_hub.on_place(turn)
  }, [session, editor])
}
