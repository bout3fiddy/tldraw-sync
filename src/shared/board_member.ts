import { assert } from './assert'
import { board_name_clean } from './board_session'

// An agent that carries on a chat another agent began names that chat, by the id of the agent
// that began it. An agent that began its own chat names none: its chat is its own id, so an agent
// that takes the name of one that has left begins a chat of its own. Lines keep the member that
// took or wrote them, so they stay in their chat after their agent leaves.
export type BoardMember = { readonly id: string; readonly label: string; readonly chat?: string }
export const initial_member: BoardMember = { id: 'initial', label: 'Agent' }
export const member_id_valid = (id: unknown): id is string =>
  typeof id === 'string' && (id === 'initial' || /^m-[0-9a-f]{16}-[1-9]\d{0,15}$/.test(id))
export const member_label_valid = (label: unknown): label is string =>
  typeof label === 'string' && board_name_clean(label, 64) === label
export const member_valid = (value: unknown): value is BoardMember => {
  const member = value as Partial<BoardMember> | null
  const carries = member?.chat !== undefined
  return (
    !!member &&
    member_id_valid(member.id) &&
    member_label_valid(member.label) &&
    (!carries ||
      (member_label_valid(member.chat) &&
        member.chat !== member.label &&
        member.chat !== member.id)) &&
    Object.keys(member).length === 2 + Number(carries)
  )
}

// The chat an agent is in, by the id of the agent that began it: the one it carries on, else its
// own.
export function member_chat(member: BoardMember): string {
  assert(member_id_valid(member.id), 'an agent has an id')
  assert(member.chat === undefined || member.chat !== member.id, 'a chat is carried by another')
  return member.chat ?? member.id
}

// Where a member joined among its board's members: the first agent before any other.
function member_place(id: string): number {
  assert(member_id_valid(id), 'a member is placed by its id')
  const place = id === initial_member.id ? 0 : Number(id.slice(id.lastIndexOf('-') + 1))
  assert(Number.isSafeInteger(place) && place >= 0, 'a member has a place')
  return place
}

// Until 2026-12-09 a chat was named by the name of the agent that began it, so an agent that took
// the name of one that had left was put in its chat. A member that carries on a chat named so is
// read as carrying on the chat of the last agent of that name to join before it, of those heard
// on the board; else of the first agent heard to carry that chat on.
export type ChatsRead = (member: BoardMember) => BoardMember
export function chats_by_id(heard: readonly BoardMember[]): ChatsRead {
  assert(heard.every(member_valid), 'the members heard are whole')
  const members = [...new Map(heard.map((one) => [one.id, one])).values()]
  const placed = members.sort((a, b) => member_place(a.id) - member_place(b.id))

  return (member) => {
    if (member.chat === undefined || member_id_valid(member.chat)) return member

    const named = member.chat
    const place = member_place(member.id)
    const before = placed.filter((one) => member_place(one.id) < place)
    const began = before.filter((one) => one.label === named && one.chat === undefined).at(-1)
    const first = before.find((one) => one.chat === named)
    const chat = (began ?? first)?.id
    const read = chat === undefined ? { id: member.id, label: member.label } : { ...member, chat }
    assert(member_valid(read), 'a chat read by id is one a member can be in')
    assert(read.id === member.id && read.label === member.label, 'a member is read as itself')
    return read
  }
}
