// The project commands: list the projects, make one at the top or in another, move one, and
// file a board in one or in none. A project is a name over some boards and projects. It changes
// nothing about a board: the same id, address and binding before and after a move.

import { generation_headers } from '../shared/generation'
import { assert } from '../shared/assert'
import {
  boards_loose,
  project_boards,
  project_id_pattern,
  project_of,
  project_path,
  projects_ordered,
  type BoardProject,
} from '../shared/board_project'
import { board_label, type BoardSession } from '../shared/board_session'
import {
  path_projects,
  path_projects_move,
  path_sessions,
  path_sessions_move,
} from '../shared/constants'
import { api_request, board_find } from './board_client'
import { data_directory } from './board_process'
import { not_running, session_unknown, type Options } from './commands'
import { failure, success, type Outcome } from './output'

const command_list = 'tldraw-sync project-list --json'

type Listed = {
  sessions: BoardSession[]
  projects: BoardProject[]
  arranged?: string[]
  port: number
  generation: string | null
}

export async function project_list(): Promise<Outcome> {
  const listed = await list_read()

  if ('kind' in listed) return listed

  const { sessions, projects } = listed

  // A project inside another sits in two spaces from it, and its boards two more.
  const human = projects_ordered(projects).flatMap((project) => {
    const indent = '  '.repeat(project_path(projects, project.id).length)
    const line = (session: BoardSession) =>
      `${indent}  ${session.id.padEnd(16)}  ${board_label(session)}`
    const boards = project_boards(project, sessions).map(line)
    return [`${indent}${project.id}  ${project.name}`, ...boards]
  })
  const line = (session: BoardSession) => `    ${session.id.padEnd(16)}  ${board_label(session)}`
  const loose = boards_loose(projects, sessions, listed.arranged ?? [])

  if (loose.length > 0) human.push('  In no project', ...loose.map(line))

  const count = `${projects.length} ${projects.length === 1 ? 'project' : 'projects'}:`
  assert(loose.length <= sessions.length, 'loose boards are listed boards')
  return success(
    'projects',
    [count, ...human].join('\n'),
    projects.map((project) => project.id).join('\n'),
    { projects, loose: loose.map((session) => session.id) },
  )
}

export async function project_create(options: Options): Promise<Outcome> {
  if (options.name === null) {
    return usage('Name the project with --name.', 'project-create')
  }

  const found = await board_find(data_directory())

  if (found.kind !== 'running') return not_running(found)

  if (options.in !== undefined && !project_id_pattern.test(options.in)) {
    return usage('--in takes a project id from project-list: 16 hex digits.', 'project-create')
  }

  const { port, generation } = found.status
  const body = JSON.stringify({ name: options.name, parent: options.in ?? null })
  const answer = await api_request(port, path_projects, body, generation_headers(generation))

  if (answer.kind === 'unreachable') return not_running({ kind: 'not_running' })

  if (answer.status !== 200) return refused(answer.body, answer.status)

  const project = answer.body.project as BoardProject
  assert(typeof project.id === 'string', 'a created project has an id')
  const human = `Created the project ${project.name} (${project.id}).`
  return success('project_created', human, project.id, { project })
}

// Files --session in --project, or in no project with --loose. Where the board is now is read
// first and sent with the move, so a move made on an old list is refused, not applied.
export async function session_move(options: Options): Promise<Outcome> {
  const to = options.project ?? null
  const loose = options.loose === true

  if (options.session === null || (to === null) === !loose) {
    const message = 'Name the board with --session <id>, and --project <id> or --loose.'
    return usage(message, 'session-move')
  }

  if (to !== null && !project_id_pattern.test(to)) {
    return usage('--project takes an id from project-list: 16 hex digits.', 'session-move')
  }

  const listed = await list_read()

  if ('kind' in listed) return listed

  if (!listed.sessions.some((session) => session.id === options.session)) {
    return session_unknown(options.session)
  }

  const from = project_of(listed.projects, options.session)?.id ?? null
  const body = JSON.stringify({ session: options.session, project: to, from })
  const headers = generation_headers(listed.generation)
  const answer = await api_request(listed.port, path_sessions_move, body, headers)

  if (answer.kind === 'unreachable') return not_running({ kind: 'not_running' })

  if (answer.status !== 200) return refused(answer.body, answer.status)

  const project = answer.body.project as BoardProject | null
  assert((project?.id ?? null) === to, 'the board is where it was sent')
  const where = project === null ? 'no project' : `${project.name} (${project.id})`
  return success('session_moved', `Moved ${options.session} to ${where}.`, options.session, {
    session: options.session,
    project,
  })
}

// Moves --project into --in, or to the top with --top. Where it is now is read first and sent
// with the move, so a move made on an old list is refused, not applied.
export async function project_move(options: Options): Promise<Outcome> {
  const to = options.in ?? null
  const id = options.project

  if (id === undefined || (to === null) === (options.top !== true)) {
    return usage('Name the project with --project <id>, and --in <id> or --top.', 'project-move')
  }

  if (!project_id_pattern.test(id) || (to !== null && !project_id_pattern.test(to))) {
    return usage('--project and --in take ids from project-list: 16 hex digits.', 'project-move')
  }

  const listed = await list_read()

  if ('kind' in listed) return listed

  const from = listed.projects.find((project) => project.id === id)?.parent ?? null
  const body = JSON.stringify({ project: id, to, from })
  const headers = generation_headers(listed.generation)
  const answer = await api_request(listed.port, path_projects_move, body, headers)

  if (answer.kind === 'unreachable') return not_running({ kind: 'not_running' })

  if (answer.status !== 200) return refused(answer.body, answer.status)

  const project = answer.body.project as BoardProject
  assert((project.parent ?? null) === to, 'the project is where it was sent')
  const where = to === null ? 'the top' : `${to}`
  return success('project_moved', `Moved ${project.name} (${id}) to ${where}.`, id, { project })
}

async function list_read(): Promise<Listed | Outcome> {
  const found = await board_find(data_directory())

  if (found.kind !== 'running') return not_running(found)

  const { port, generation } = found.status
  const answer = await api_request(port, path_sessions, null)

  if (answer.kind === 'unreachable') return not_running({ kind: 'not_running' })

  const { sessions, projects } = answer.body

  if (answer.status !== 200 || !Array.isArray(sessions)) return refused(answer.body, answer.status)

  if (!Array.isArray(projects)) {
    return failure('upgrade_required', 'The running board is from before projects.', {
      action: 'ask_human',
      message: 'Restart the board with this version, then try again.',
    })
  }

  return { sessions, projects, port, generation: generation ?? null }
}

function usage(message: string, command: string): Outcome {
  return failure('usage_error', message, {
    action: 'fix_usage',
    command: `tldraw-sync ${command} --help`,
  })
}

function refused(body: Record<string, unknown>, status: number): Outcome {
  const code =
    typeof body.code === 'string' && /^[a-z_]+$/.test(body.code) ? body.code : 'request_failed'
  const text = typeof body.message === 'string' ? body.message : `The board answered ${status}.`
  const message = text.endsWith('.') ? text : `${text}.`

  if (code === 'projects_full') {
    return failure(code, message, { action: 'ask_human', message: 'Reuse an existing project.' })
  }

  return failure(code, message, { action: 'retry', command: command_list })
}
