import { board_name_clean } from './board_session'

export type BoardMember = { readonly id: string; readonly label: string }
export const initial_member: BoardMember = { id: 'initial', label: 'Agent' }
export const member_id_valid = (id: unknown): id is string =>
  typeof id === 'string' && (id === 'initial' || /^m-[0-9a-f]{16}-[1-9]\d{0,15}$/.test(id))
export const member_label_valid = (label: unknown): label is string =>
  typeof label === 'string' && board_name_clean(label, 64) === label
export const member_valid = (value: unknown): value is BoardMember => {
  const member = value as Partial<BoardMember> | null
  return (
    !!member &&
    member_id_valid(member.id) &&
    member_label_valid(member.label) &&
    Object.keys(member).length === 2
  )
}
