// The board's chat, opened from one button at the top right of the canvas. It slides over the
// right of the canvas, or up from the bottom of a narrow one, without stopping it: the sketch
// keeps its camera, the iPad keeps drawing, and the stage keeps rendering the image agents
// fetch. An answer not yet read here is a violet square on the button. Each device remembers
// whether its chat was open. Its edge sets its width, and pulled on past the narrowest, takes
// the chat with the finger and, let go far or fast enough, puts it away.

import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Role } from '../shared/constants'
import { follow_hub } from './follow_client'
import { icon_chat, icon_chat_down } from './icons'
import { ChatSize, use_chat_width } from './chat_resize'
import { SheetEdge, sheet_query, type SheetRest } from './chat_sheet'
import { use_presence } from './motion'
import { use_media } from './use_media'

export const chat_drawer_id = 'board-chat'

// Stored under the key the retired view tabs used. Only 'chat' opens the chat: any other
// choice, such as the retired Side by side or Agent canvas, opens the canvas and is written
// over.
export function use_chat_open(role: Role, session?: string): [boolean, (open: boolean) => void] {
  const key = `tldraw-sync.view.${role}`
  const [open, open_set] = useState(() => chat_stored(key))
  const choose = useCallback(
    (next: boolean) => {
      open_set(next)
      chat_store(key, next)
      if (session !== undefined) follow_hub.push_place({ board: session, chat_open: next })
    },
    [key, session],
  )
  useEffect(
    () =>
      follow_hub.on_place((place) => {
        if (session !== undefined && place.board !== null && place.board !== session) return
        open_set(place.chat_open)
        chat_store(key, place.chat_open)
      }),
    [key, session],
  )
  return [open, choose]
}

export function chat_open_stored(role: Role): boolean {
  return chat_stored(`tldraw-sync.view.${role}`)
}

// Kept open or shut for the next board this device opens, as a board on its chat from an ask.
export function chat_open_keep(role: Role, open: boolean): void {
  chat_store(`tldraw-sync.view.${role}`, open)
}

function chat_stored(key: string): boolean {
  try {
    const stored = window.localStorage.getItem(key)

    if (stored === 'chat') return true

    if (stored !== null && stored !== 'sketch') chat_store(key, false)

    return false
  } catch {
    return false
  }
}

function chat_store(key: string, open: boolean): void {
  try {
    window.localStorage.setItem(key, open ? 'chat' : 'sketch')
  } catch {
    // Private browsing may refuse storage; the choice still holds for this visit.
  }
}

type ButtonProps = {
  open: boolean
  unread: number

  // Whether an agent is connected, or null until the board has said.
  present: boolean | null
  onToggle: () => void
}

// Whether an agent is there is a mark on the bubble, whether the chat is open or not: a filled
// dot while one is connected, an empty ring once none is. On an upright phone the button is its
// bubble alone, the word kept for its name, and the count of answers sits on the bubble; with
// the chat pulled up over the whole screen, it shows the way back down instead (`styles.css`).
export function ChatButton({ open, unread, present, onToggle }: ButtonProps) {
  return (
    <div className="chat-toggle">
      <button
        type="button"
        className="chat-toggle__button"
        aria-expanded={open}
        aria-controls={chat_drawer_id}
        onClick={onToggle}
      >
        <span className="chat-toggle__icon">
          {icon_chat}
          {present !== null && (
            <span
              className="chat-toggle__presence"
              data-testid="chat-presence"
              data-present={present}
              aria-hidden="true"
            />
          )}
        </span>
        <span className="chat-toggle__down" aria-hidden="true">
          {icon_chat_down}
        </span>
        <span className="chat-toggle__label">Chat</span>
        {present !== null && (
          <span className="visually-hidden">
            , {present ? 'agent connected' : 'no agent connected'}
          </span>
        )}
        {unread > 0 && (
          <>
            <span className="chat-toggle__unread" data-testid="chat-unread" aria-hidden="true">
              {unread > 9 ? '9+' : unread}
            </span>
            <span className="visually-hidden">
              , {unread} new {unread === 1 ? 'answer' : 'answers'}
            </span>
          </>
        )}
      </button>
    </div>
  )
}

type DrawerProps = { role: Role; open: boolean; onClose: () => void; children: ReactNode }

// It slides in as it opens and away as it closes, from wherever a pull on its edge has it. On a
// narrow screen it is a sheet from the bottom (`chat_sheet.tsx`), which opens halfway each time.
export function ChatDrawer({ role, open, onClose, children }: DrawerProps) {
  const width = use_chat_width(role)
  const presence = use_presence<HTMLElement>(open)
  const sheet = use_media(sheet_query)
  const [rest, rest_set] = useState<SheetRest>('half')

  if (!presence.mounted && rest !== 'half') rest_set('half')

  if (!presence.mounted) return null

  const key_down = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape') return

    event.preventDefault()
    onClose()
  }
  return (
    <aside
      ref={presence.ref}
      id={chat_drawer_id}
      className="drawer"
      aria-label="Chat"
      onKeyDown={key_down}
      {...presence.props}
    >
      {children}
      {sheet ? (
        <SheetEdge rest={rest} rest_set={rest_set} controls={chat_drawer_id} close={onClose} />
      ) : (
        <ChatSize {...width} controls={chat_drawer_id} close={onClose} />
      )}
    </aside>
  )
}
