// The to-do commands: list open and suggested items, suggest a human-only follow-up behind the
// server's anti-flood gates, or add a to-do directly (by the person, or by an agent when
// explicitly asked in a verified human turn).

import { board_query } from '../shared/board_session'
import { generation_headers } from '../shared/generation'
import {
  path_todos,
  todo_date_valid,
  todo_key_clean,
  todo_title_clean,
  type TodoItem,
  type TodoState,
} from '../shared/todos'
import { api_request, board_find } from './board_client'
import { data_directory } from './board_process'
import type { Options } from './commands'
import { failure, success, type Outcome } from './output'
import { binding_read } from './whiteboard_file'
import { binding_headers, machine_headers } from './whiteboard_scope'

const help_of = (command: string) => `tldraw-sync ${command} --help`

async function daemon_find(): Promise<
  { readonly port: number; readonly generation: string | undefined } | Outcome
> {
  const found = await board_find(data_directory())
  if (found.kind !== 'running') {
    return failure('not_running', 'No board is running on this computer.', {
      action: 'run',
      command: 'tldraw-sync start',
    })
  }
  return { port: found.status.port, generation: found.status.generation }
}

function binding_load(binding_path: string, command: string) {
  try {
    return binding_read(binding_path)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid binding file.'
    return failure('invalid_binding', message, { action: 'fix_usage', command: help_of(command) })
  }
}

function line_of(item: TodoItem): string {
  const due = item.due_date ? `  due ${item.due_date}` : ''
  const who = item.who ? `  (${item.who})` : ''
  return `  [${item.status}] ${item.title}${due}${who}  ${item.id}`
}

export async function todo_list(options: Options): Promise<Outcome> {
  const daemon = await daemon_find()
  if ('kind' in daemon) return daemon

  const answer = await api_request(daemon.port, path_todos, null, machine_headers())
  if (answer.kind === 'unreachable') {
    return failure('not_running', 'Could not reach the running board.', {
      action: 'run',
      command: 'tldraw-sync start',
    })
  }
  if (answer.status !== 200) {
    const body = answer.body as { error?: string; message?: string }
    return failure(body.error ?? 'todos_failed', body.message ?? 'Could not read to-dos.', {
      action: 'retry',
      command: 'tldraw-sync todo-list --json',
    })
  }
  const state = answer.body as unknown as TodoState
  const filtered =
    options.project !== undefined
      ? state.items.filter((one) => one.project === options.project)
      : state.items
  const open = filtered.filter((one) => one.status === 'open')
  const suggested = filtered.filter((one) => one.status === 'suggested')
  const lines = [
    `${open.length} open, ${suggested.length} suggested:`,
    ...open.map(line_of),
    ...suggested.map(line_of),
  ]
  const quiet = [...open, ...suggested]
    .map((one) => `${one.id}\t${one.status}\t${one.title}`)
    .join('\n')
  return success('todos', lines.join('\n'), quiet, {
    version: state.version,
    items: filtered,
    muted_boards: state.muted_boards,
  })
}

function validate_common(options: Options, command: string): string | Outcome {
  const title = options.title ? todo_title_clean(options.title) : null
  if (title === null) {
    return failure('usage_error', 'Pass --title <words> with a short one-line title.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  if (options.due !== undefined && !todo_date_valid(options.due)) {
    return failure('usage_error', 'Pass --due as YYYY-MM-DD.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  if (options.key !== undefined && todo_key_clean(options.key) === null) {
    return failure('usage_error', 'Pass --key with lowercase letters, digits, or : . - _ /.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  return title
}

export async function todo_suggest(options: Options): Promise<Outcome> {
  const command = 'todo-suggest'
  if (!options.binding) {
    return failure('usage_error', 'Pass --binding <file> to suggest a to-do.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  const title = validate_common(options, command)
  if (typeof title !== 'string') return title
  const binding = binding_load(options.binding, command)
  if ('kind' in binding) return binding
  const daemon = await daemon_find()
  if ('kind' in daemon) return daemon

  const payload = {
    action: 'suggest',
    title,
    ...(options.note !== undefined ? { note: options.note } : {}),
    ...(options.due !== undefined ? { due_date: options.due } : {}),
    ...(options.key !== undefined ? { key: options.key } : {}),
    ...(options.event !== undefined ? { event: options.event } : {}),
    ...(options.replace !== undefined ? { replace: options.replace } : {}),
  }
  const answer = await api_request(
    daemon.port,
    `${path_todos}?${board_query(binding.session)}`,
    JSON.stringify(payload),
    binding_headers(binding),
  )
  if (answer.kind === 'unreachable') {
    return failure('not_running', 'Could not reach the running board.', {
      action: 'run',
      command: 'tldraw-sync start',
    })
  }
  const body = answer.body as {
    error?: string
    message?: string
    item?: TodoItem
    deduped?: boolean
    existing?: TodoItem[]
  }
  if (answer.status !== 200 || body.item === undefined) {
    return failure(
      body.error ?? 'suggest_refused',
      body.message ?? 'Could not suggest that to-do.',
      { action: 'fix_usage', command: help_of(command) },
      1,
      body.existing !== undefined ? { existing: body.existing } : undefined,
    )
  }
  const verb = body.deduped ? 'Updated' : 'Suggested'
  return success('todo_suggested', `${verb}: ${body.item.title} (${body.item.id})`, body.item.id, {
    item: body.item,
    deduped: body.deduped === true,
  })
}

export async function todo_add(options: Options): Promise<Outcome> {
  const command = 'todo-add'
  const title = options.title ? todo_title_clean(options.title) : null
  if (title === null) {
    return failure('usage_error', 'Pass --title <words> with a short one-line title.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  if (options.due !== undefined && !todo_date_valid(options.due)) {
    return failure('usage_error', 'Pass --due as YYYY-MM-DD.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }

  const daemon = await daemon_find()
  if ('kind' in daemon) return daemon

  let query = path_todos
  let headers: Record<string, string> = {
    ...machine_headers(),
    ...generation_headers(daemon.generation),
  }
  if (options.binding) {
    const binding = binding_load(options.binding, command)
    if ('kind' in binding) return binding
    query = `${path_todos}?${board_query(binding.session)}`
    headers = binding_headers(binding)
  }

  const payload = {
    action: 'add',
    title,
    ...(options.note !== undefined ? { note: options.note } : {}),
    ...(options.due !== undefined ? { due_date: options.due } : {}),
    ...(options.key !== undefined ? { key: options.key } : {}),
    ...(options.project !== undefined ? { project: options.project } : {}),
    ...(options['requested-by'] !== undefined ? { requested_by: options['requested-by'] } : {}),
  }
  const answer = await api_request(daemon.port, query, JSON.stringify(payload), headers)
  if (answer.kind === 'unreachable') {
    return failure('not_running', 'Could not reach the running board.', {
      action: 'run',
      command: 'tldraw-sync start',
    })
  }
  const body = answer.body as {
    error?: string
    message?: string
    item?: TodoItem
    deduped?: boolean
  }
  if (answer.status !== 200 || body.item === undefined) {
    return failure(body.error ?? 'add_refused', body.message ?? 'Could not add that to-do.', {
      action: 'fix_usage',
      command: help_of(command),
    })
  }
  return success('todo_added', `Added: ${body.item.title} (${body.item.id})`, body.item.id, {
    item: body.item,
    deduped: body.deduped === true,
  })
}
