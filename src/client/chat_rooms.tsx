// The board's chats at the head of the chat, in one line: a pill names the chat open, with the
// other chats here as small discs beside it and a count of their news. Touched, it opens the
// list of every chat on the board, those here now and those whose agents have all left; held,
// it brings up End for the open chat's agent. However many agents there are, the head stays
// one line, so the conversation keeps its room. The parts of the Paper design "Chats, new or
// joined", round 2.

import type { KeyboardEvent, ReactNode } from 'react'
import { assert } from '../shared/assert'
import { AgentDisc } from './agent_disc'
import { agent_tint } from './agent_color'
import { use_end_hold } from './chat_agents'
import type { Room } from './chat_lanes'
import { icon_fold, icon_people } from './icons'
import './chat_rooms.css'
import { Button } from './button'

export const rooms_sheet_id = 'chat-rooms'

// The other chats shown as discs beside the open one's name; the rest are in the list.
const others_shown_max = 3

// A chat is named by its agent here, else by the last agent heard in it.
export const room_name = (room: Room) => room.here ?? room.names.at(-1) ?? room.lane

// The agents heard in a chat, as a list of names is said.
export function room_names(room: Room): string {
  const names = room.here === null ? room.names : [room.here]
  const all = names.length === 0 ? [room.lane] : names
  return all.length === 1 ? all[0]! : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
}

// The people's chat, on a board that has had guests: a chat of the list like any other, which
// no agent hears. Its line, who is here, stands under the head in every chat.
export type PeopleRoom = {
  open: boolean
  choose: (open: boolean) => void
  names: string
  last: string | null
  at_ms: number | null
  unread: number
  line: ReactNode
  thread: ReactNode
  foot: ReactNode
}

// The people's chat has a disc of its own, in the guests' slate: no agent's creature is in it.
export function PeopleDisc() {
  return (
    <span className="chat__disc mp-people-disc" aria-hidden="true">
      {icon_people}
    </span>
  )
}

// The head's pill while the people's chat is open: it opens the list of chats, as the agents'
// pill does.
export function PeopleSwitch({
  news,
  open,
  toggle,
}: {
  news: number
  open: boolean
  toggle: () => void
}) {
  const told = news > 0 ? `, ${news} new in other chats` : ''
  return (
    <button
      type="button"
      className="chat__agent chat__switch mp-people-switch"
      aria-label={`People${told}. Chats`}
      aria-expanded={open}
      aria-controls={rooms_sheet_id}
      onClick={toggle}
    >
      {open ? (
        <span className="chat__switch-title">Chats</span>
      ) : (
        <>
          <PeopleDisc />
          <span className="chat__switch-name">People</span>
          {news > 0 && (
            <span className="chat__agent-unread" aria-hidden="true">
              {news > 9 ? '9+' : news}
            </span>
          )}
        </>
      )}
      <span className="chat__switch-caret" aria-hidden="true">
        {icon_fold}
      </span>
    </button>
  )
}

type SwitchProps = {
  room: Room
  rooms: readonly Room[]
  named: readonly string[]

  // Whether the open chat's agent is connected; null until the board has said, and false for a
  // chat whose agents have left.
  connected: boolean | null
  working: (room: Room) => boolean
  open: boolean
  toggle: () => void
  end: ((name: string) => void) | undefined
}

export function ChatSwitch(props: SwitchProps) {
  const { room, rooms, named, connected, working, open, toggle } = props
  const name = room_name(room)
  const others = rooms.filter((other) => other.lane !== room.lane && other.here !== null)
  const news = rooms.reduce((count, other) => count + (other === room ? 0 : other.unread), 0)
  const hold = use_end_hold(name, room.here === null ? undefined : props.end)
  const away = connected === false ? ', not connected' : ''
  const told = news > 0 ? `, ${news} new in other chats` : ''
  assert(others.length < rooms.length, 'the open chat is not among the others')
  return (
    <button
      type="button"
      className="chat__agent chat__switch"
      aria-label={`${name}${working(room) ? ', working' : ''}${away}${told}. Chats`}
      aria-expanded={open}
      aria-controls={rooms_sheet_id}
      data-working={working(room)}
      data-present={connected ?? undefined}
      style={agent_tint(name, named)}
      {...hold.props}
      onClick={(event) => hold.tapped(event) && toggle()}
    >
      {open ? (
        <span className="chat__switch-title">Chats</span>
      ) : (
        <SwitchWho name={name} others={others} news={news} named={named} working={working} />
      )}
      <span className="chat__switch-caret" aria-hidden="true">
        {icon_fold}
      </span>
    </button>
  )
}

type WhoProps = {
  name: string
  others: readonly Room[]
  news: number
  named: readonly string[]
  working: (room: Room) => boolean
}

// Closed, the pill names the open chat, with the others here beside it and their news.
function SwitchWho({ name, others, news, named, working }: WhoProps) {
  return (
    <>
      <AgentDisc name={name} agents={named} />
      <span className="chat__switch-name">{name}</span>
      {others.length > 0 && (
        <span className="chat__switch-others" aria-hidden="true">
          {others.slice(0, others_shown_max).map((other) => (
            <span
              key={other.lane}
              data-working={working(other)}
              style={agent_tint(room_name(other), named)}
            >
              <AgentDisc name={room_name(other)} agents={named} />
            </span>
          ))}
        </span>
      )}
      {news > 0 && (
        <span className="chat__agent-unread" aria-hidden="true">
          {news > 9 ? '9+' : news}
        </span>
      )}
    </>
  )
}

type SheetProps = {
  rooms: readonly Room[]
  open: Room | null
  people?: PeopleRoom
  choose_people?: () => void
  named: readonly string[]
  connected: (room: Room) => boolean | null
  working: (room: Room) => boolean
  choose: (room: Room) => void
  close: () => void
  when: (ms: number) => string
}

// Every chat of the board: here now, then earlier, latest first. A touch opens one. Open, the
// list is the chat's whole body: the conversation, its field and what stands over them wait
// unseen below until it is put away, so nothing lies across it.
export function ChatsSheet(props: SheetProps) {
  const { rooms, open, named, connected, working, choose, close, when, people } = props
  const here = rooms.filter((room) => room.here !== null)
  const earlier = rooms.filter((room) => room.here === null)
  const key_down = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return

    // The list is put away, and only it: the chat stays open.
    event.stopPropagation()
    close()
  }
  const row = (room: Room) => (
    <li key={room.lane}>
      <RoomRow
        room={room}
        named={named}
        open={people?.open !== true && room.lane === open?.lane}
        connected={connected(room)}
        working={working(room)}
        when={when}
        choose={() => choose(room)}
      />
    </li>
  )
  return (
    <div
      id={rooms_sheet_id}
      className="chat__sheet chat__rooms"
      role="group"
      aria-label="Chats"
      onKeyDown={key_down}
    >
      {people && props.choose_people && (
        <section className="chat__rooms-part" aria-label="People">
          <p className="chat__rooms-heading">People</p>
          <ul className="chat__rooms-list">
            <li>
              <PeopleRow people={people} when={when} choose={props.choose_people} />
            </li>
          </ul>
        </section>
      )}
      {here.length > 0 && (
        <section className="chat__rooms-part" aria-label="Here now">
          <p className="chat__rooms-heading">Here now</p>
          <ul className="chat__rooms-list">{here.map(row)}</ul>
        </section>
      )}
      {earlier.length > 0 && (
        <section className="chat__rooms-part" aria-label="Earlier">
          <p className="chat__rooms-heading">Earlier</p>
          <ul className="chat__rooms-list">{earlier.map(row)}</ul>
        </section>
      )}
    </div>
  )
}

type RowProps = {
  room: Room
  named: readonly string[]
  open: boolean
  connected: boolean | null
  working: boolean
  when: (ms: number) => string
  choose: () => void
}

// One chat: who is in it, its latest words, and its news or when it last spoke. Its agent at
// work turns a ring round its creature, as on the chip.
function RoomRow({ room, named, open, connected, working, when, choose }: RowProps) {
  const name = room_name(room)
  const news = room.unread > 0 ? `${room.unread} new` : null
  const at = room.at_ms === null ? null : when(room.at_ms)
  const away = connected === false && room.here !== null ? ', not connected' : ''
  const said = `${working ? ', working' : ''}${away}`
  return (
    <Button
      kind="row"
      className="chat__room"
      aria-current={open || undefined}
      data-present={connected ?? undefined}
      data-working={working}
      style={agent_tint(name, named)}
      onClick={choose}
    >
      <AgentDisc name={name} agents={named} />
      <span className="chat__room-what">
        <span className="chat__room-name">{room_names(room)}</span>
        {said !== '' && <span className="visually-hidden">{said}</span>}
        {room.last !== null && <span className="chat__room-line">{room.last}</span>}
      </span>
      {(news !== null || at !== null) && (
        <span className="chat__room-when" data-news={news !== null}>
          {at}
          {news !== null && (
            <span className="chat__room-news">
              {room.unread > 9 ? '9+' : room.unread}
              <span className="visually-hidden"> new</span>
            </span>
          )}
        </span>
      )}
    </Button>
  )
}

// The people's chat in the list: who is in it, its latest words, and its news.
function PeopleRow(props: {
  people: PeopleRoom
  when: (ms: number) => string
  choose: () => void
}) {
  const { people, when, choose } = props
  const at = people.at_ms === null ? null : when(people.at_ms)
  const news = people.unread > 0
  return (
    <Button
      kind="row"
      className="chat__room"
      aria-current={people.open || undefined}
      onClick={choose}
    >
      <PeopleDisc />
      <span className="chat__room-what">
        <span className="chat__room-name">{people.names}</span>
        <span className="chat__room-line">{people.last ?? 'No agent hears this chat'}</span>
      </span>
      {(news || at !== null) && (
        <span className="chat__room-when" data-news={news}>
          {at}
          {news && (
            <span className="chat__room-news">
              {people.unread > 9 ? '9+' : people.unread}
              <span className="visually-hidden"> new</span>
            </span>
          )}
        </span>
      )}
    </Button>
  )
}

// When a chat last spoke, as the list says it: the hour today, else the day.
export function room_when(ms: number, now_ms: number): string {
  const day = (at: number) => new Date(at).toDateString()
  const then = new Date(ms)

  if (day(ms) === day(now_ms)) return hour_format.format(then)

  if (day(ms) === day(now_ms - 86_400_000)) return 'Yesterday'

  if (now_ms - ms < 6 * 86_400_000) return weekday_format.format(then)

  return date_format.format(then)
}

const hour_format = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const weekday_format = new Intl.DateTimeFormat('en-GB', { weekday: 'short' })
const date_format = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
