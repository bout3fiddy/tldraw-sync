import { assert } from './assert'
import { board_name_clean } from './board_session'

// An agent that carries on a chat another agent began names that chat, by the name of the agent
// that began it. An agent that began its own chat names none: its chat is its own name. Lines
// keep the member that took or wrote them, so they stay in their chat after their agent leaves.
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
    (!carries || (member_label_valid(member.chat) && member.chat !== member.label)) &&
    Object.keys(member).length === 2 + Number(carries)
  )
}

// The chat an agent is in: the one it carries on, else its own.
export function member_chat(member: { readonly label: string; readonly chat?: string }): string {
  assert(member.label.length > 0, 'an agent has a name')
  assert(member.chat === undefined || member.chat !== member.label, 'a chat is carried by another')
  return member.chat ?? member.label
}
