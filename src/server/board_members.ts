import { assert } from '../shared/assert'
import { initial_member, member_valid, type BoardMember } from '../shared/board_member'
import { board_default_id } from '../shared/board_session'
import { StorageError } from './storage'

export type Roster = { version: number; members: readonly BoardMember[] }
export type Rosters = ReadonlyMap<string, Roster>

// Charge member rows, not version digits or empty rosters. Revocation must still fit when all
// membership space is in use. The remaining registry budget covers the fixed per-board metadata.
export const roster_bytes_max = 48 * 1024
export const roster_size = (rosters: Rosters) => {
  let bytes = 0

  for (const roster of rosters.values()) {
    if (roster.members.length) bytes += Buffer.byteLength(JSON.stringify(roster.members))
  }

  return bytes
}

export const rosters_read = (
  input: unknown,
  ids: Set<string>,
  owners: ReadonlyMap<string, string>,
) => {
  const bad = () => new StorageError('Invalid board membership registry.')

  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad()

  const rosters = new Map<string, Roster>()

  for (const [id, roster] of Object.entries(input)) {
    if (
      !ids.has(id) ||
      id === board_default_id ||
      !Number.isSafeInteger(roster?.version) ||
      roster.version < 1 ||
      !Array.isArray(roster.members)
    )
      throw bad()

    const used = new Set<string>()
    const labels = new Set<string>()

    for (const member of roster.members) {
      if (
        !member_valid(member) ||
        member.id === 'initial' ||
        member.id === owners.get(id) ||
        Number(member.id.split('-')[2]) > roster.version ||
        used.has(member.id) ||
        labels.has(member.label) ||
        (owners.has(id) && member.label === initial_member.label)
      ) {
        throw bad()
      }

      used.add(member.id)
      labels.add(member.label)
    }

    assert(used.size === roster.members.length, 'one identity per restored membership')
    assert(labels.size === used.size, 'restored labels identify members without ambiguity')
    rosters.set(id, { version: roster.version, members: roster.members })
  }

  if (roster_size(rosters) > roster_bytes_max) throw bad()

  return rosters
}
