import { assert } from './assert'
import { board_id_pattern } from './board_session'
import { credential_pattern, events_count_max, owner_pattern } from './whiteboard'

export type DeliveryCounts = {
  session: string
  unpolled: number
  queued: number
  received: number
  working: number
}

export type TakeoverPlan = {
  workflow_version: 1
  session: string
  revision: string
  leave: string | null
  displace: string | null
  deliveries: DeliveryCounts[]
  interrupted: { session: string; id: string; state: 'queued' | 'received' | 'working' }[]
  recovery: string | null
}

export function takeover_plan(value: unknown, session: string): value is TakeoverPlan {
  assert(board_id_pattern.test(session), 'inspection has one exact target')

  if (session === 'default' || !value || typeof value !== 'object') return false

  const plan = value as Partial<TakeoverPlan>
  const { revision, leave, displace, recovery, deliveries } = plan

  if (plan.workflow_version !== 1 || plan.session !== session) return false

  if (typeof revision !== 'string' || !credential_pattern.test(revision)) return false

  if (leave !== null && (typeof leave !== 'string' || !board_id_pattern.test(leave))) return false

  if (displace !== null && (typeof displace !== 'string' || !owner_pattern.test(displace))) {
    return false
  }

  if (recovery !== null && (typeof recovery !== 'string' || !credential_pattern.test(recovery))) {
    return false
  }

  if (!Array.isArray(deliveries) || deliveries.length !== (leave ? 2 : 1)) return false

  return deliveries_match(session, leave, recovery, deliveries, plan.interrupted)
}

const deliveries_match = (session: string, leave: string | null, recovery: string | null,
  deliveries: DeliveryCounts[], interrupted: TakeoverPlan['interrupted'] | undefined) => {

  if (
    !Array.isArray(interrupted) ||
    interrupted.length > events_count_max * deliveries.length ||
    (interrupted.length === 0) !== (recovery === null)
  )
    return false

  if (
    !interrupted.every(
      (item) =>
        item &&
        Object.keys(item).length === 3 &&
        (item.session === session || (leave !== null && item.session === leave)) &&
        typeof item.id === 'string' &&
        /^[0-9a-f-]{36}$/.test(item.id) &&
        ['queued', 'received', 'working'].includes(item.state),
    )
  )
    return false

  if (
    new Set(interrupted.map((item) => `${item.session}:${item.id}`)).size !== interrupted.length
  ) {
    return false
  }

  return deliveries.every((row, index) => {
    if (!row || row.session !== (index === 0 ? session : leave)) return false

    const { unpolled, queued, received, working } = row
    const counts = [unpolled, queued, received, working]

    if (recovery) {
      const listed = interrupted.filter((item) => item.session === row.session)

      for (const state of ['queued', 'received', 'working'] as const) {
        if (listed.filter((item) => item.state === state).length !== row[state]) return false
      }
    }

    return (
      Object.keys(row).length === 5 &&
      counts.every((n) => Number.isSafeInteger(n) && n >= 0) &&
      unpolled + queued + received + working <= events_count_max
    )
  })
}

export function delivery_summary(row: DeliveryCounts): string {
  assert(board_id_pattern.test(row.session), 'a consequence identifies its affected board')
  assert(
    row.unpolled + row.queued + row.received + row.working <= events_count_max,
    'the displayed consequences partition a bounded journal',
  )
  return (
    `${row.session}: keep ${row.unpolled} unexposed; exposed: ${row.queued} queued, ` +
    `${row.received} received, ${row.working} working.`
  )
}
