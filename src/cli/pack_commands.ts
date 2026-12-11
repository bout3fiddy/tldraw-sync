// The pack commands: see the packs there are, fetch one or bring those kept up to their latest
// release, remove one, and give a board a pack or take it back. The shelf is this computer's,
// so it is read and filled here, whether or not the board is running; what a board is given is
// the board's, and is asked of the running board as the iPad asks it.

import path from 'node:path'
import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import { pack_name_pattern, type PackShown } from '../shared/pack'
import { api_request, board_find } from './board_client'
import { context_home } from './board_context'
import { data_directory, repo_root } from './board_process'
import { not_running, type Options } from './commands'
import { failure, success, type Outcome } from './output'
import { list_check, pack_get, pack_remove, packs_kept, packs_shown, type Refused } from './packs'
import { machine_headers } from './whiteboard_scope'

const command_list = 'tldraw-sync pack-list --json'

const home = () => context_home(data_directory(), path.join(repo_root, 'data'))

const usage = (message: string, command: string): Outcome =>
  failure('usage_error', message, { action: 'fix_usage', command: `tldraw-sync ${command} --help` })

const unreached = (answer: Refused): Outcome =>
  failure('pack_unreached', answer.refused, { action: 'retry', command: command_list })

function line(pack: Omit<PackShown, 'on'>): string {
  const kept = pack.version ?? 'not kept'
  const newer = pack.latest === null || pack.latest === pack.version
  const versions = newer ? kept : `${kept}, latest ${pack.latest}`
  return `  ${pack.name.padEnd(16)}  ${versions.padEnd(24)}  ${pack.about}`
}

// Reads the list again, so what is shown is the latest there is.
export async function pack_list(): Promise<Outcome> {
  const checked = await list_check(home())

  if ('refused' in checked) return unreached(checked)

  const packs = packs_shown(home(), null).map(({ on: _, ...pack }) => pack)
  const count = `${packs.length} ${packs.length === 1 ? 'pack' : 'packs'}:`
  const names = packs.map((pack) => pack.name).join('\n')
  return success('packs', [count, ...packs.map(line)].join('\n'), names, { packs })
}

// Fetches the latest release of the pack --name names, or of every pack kept here.
export async function pack_fetch(options: Options): Promise<Outcome> {
  if (options.name !== null && !pack_name_pattern.test(options.name)) {
    return usage('--name takes a pack name from pack-list.', 'pack-get')
  }

  const checked = await list_check(home())

  if ('refused' in checked) return unreached(checked)

  const kept = new Set(packs_kept(home()).map((pack) => pack.name))
  const wanted = checked.packs.filter((pack) =>
    options.name === null ? kept.has(pack.name) : pack.name === options.name,
  )

  if (options.name !== null && wanted.length === 0) {
    const message = `No pack on the list is named ${options.name}.`
    return failure('unknown_pack', message, { action: 'run', command: command_list })
  }

  const got = []

  for (const pack of wanted) {
    const answer = await pack_get(home(), pack)

    if ('refused' in answer) return unreached(answer)

    got.push(answer)
  }

  assert(got.length === wanted.length, 'every pack asked for was fetched')
  const said = got.map((pack) =>
    pack.was === pack.version
      ? `${pack.name} is at its latest, ${pack.version}.`
      : `Fetched ${pack.name} ${pack.version}${pack.was === null ? '' : `, was ${pack.was}`}.`,
  )
  const human = said.length > 0 ? said.join('\n') : 'No pack is kept here yet.'
  return success('packs_fetched', human, got.map((pack) => pack.version).join('\n'), { got })
}

export async function pack_removed(options: Options): Promise<Outcome> {
  if (options.name === null || !pack_name_pattern.test(options.name)) {
    return usage('Name the pack with --name.', 'pack-remove')
  }

  if (!pack_remove(home(), options.name)) {
    const message = `No pack kept here is named ${options.name}.`
    return failure('unknown_pack', message, { action: 'run', command: command_list })
  }

  return success('pack_removed', `Removed ${options.name}.`, options.name, { name: options.name })
}

// Gives the board --session names the pack --name names, or takes it back: its agents are told
// the pack from their next start.
export async function pack_given(options: Options, on: boolean): Promise<Outcome> {
  const command = on ? 'pack-give' : 'pack-take'
  const { name, session } = options

  if (name === null || !pack_name_pattern.test(name)) {
    return usage('Name the pack with --name.', command)
  }

  if (session === null || !board_id_pattern.test(session)) {
    return usage('Name the board with --session <id>, from session-list.', command)
  }

  const found = await board_find(data_directory())

  if (found.kind !== 'running') return not_running(found)

  const body = JSON.stringify({ name, on })
  const address = `/api/packs?session=${session}`
  const answer = await api_request(found.status.port, address, body, machine_headers())

  if (answer.kind === 'unreachable') return not_running({ kind: 'not_running' })

  if (answer.status !== 200) {
    const said = typeof answer.body.message === 'string' ? answer.body.message : 'Not done.'
    const code = typeof answer.body.code === 'string' ? answer.body.code : 'request_failed'
    return failure(code, said, { action: 'run', command: command_list })
  }

  const human = on
    ? `Gave ${name} to ${session}. Its agents are told it from their next start.`
    : `Took ${name} back from ${session}.`
  return success(on ? 'pack_given' : 'pack_taken', human, name, { name, session, on })
}
