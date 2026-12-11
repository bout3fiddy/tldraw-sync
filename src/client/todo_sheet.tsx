// To-do detail and creation sheet: reuses BottomSheet inside .ask-sheet (460px side panel on
// iPad wide, over dimmed page on iPad upright, full-height square bottom sheet on phone) and
// the plain list rows and fields of Settings.

import { useEffect, useRef, useState } from 'react'
import type { BoardProject } from '../shared/board_project'
import { board_label, type BoardSession } from '../shared/board_session'
import { due_label, due_tone, today_iso, type TodoItem } from '../shared/todos'
import { ask_side_query } from './ask_sheet'
import { BottomSheet } from './bottom_sheet'
import { Button } from './button'
import { chat_open_keep } from './chat_drawer'
import { chat_lane_keep } from './chat_state'
import { Disc } from './home_work'
import { icon_done, icon_row_opens } from './icons'
import {
  todo_add,
  todo_delete,
  todo_keep,
  todo_mute_board,
  todo_skip,
  todo_update,
} from './todos_data'
import { use_media } from './use_media'
import './settings_page.css'
import './todo_view.css'

type SaveAction = (fn: () => Promise<{ ok: boolean; message?: string }>, close?: boolean) => void

function iso_plus_days(base_iso: string, days: number): string {
  const [y, m, d] = base_iso.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

function DuePicker(props: {
  item: TodoItem
  today: string
  busy: boolean
  onPick: (due_date: string | null) => void
}) {
  const { item, today, busy, onPick } = props
  return (
    <div className="todo-sheet__picker">
      <div className="todo-sheet__quick">
        <Button kind="action" disabled={busy} onClick={() => onPick(today)}>
          Today
        </Button>
        <Button kind="action" disabled={busy} onClick={() => onPick(iso_plus_days(today, 1))}>
          Tomorrow
        </Button>
        <Button kind="action" disabled={busy} onClick={() => onPick(iso_plus_days(today, 7))}>
          Next week
        </Button>
        {item.due_date !== null && (
          <Button kind="quiet" disabled={busy} onClick={() => onPick(null)}>
            Clear
          </Button>
        )}
      </div>
      <input
        type="date"
        className="settings__field"
        aria-label="Due date"
        value={item.due_date ?? ''}
        onChange={(e) => onPick(e.currentTarget.value === '' ? null : e.currentTarget.value)}
      />
    </div>
  )
}

function ProjectPicker(props: {
  selected: string | null
  projects: readonly BoardProject[]
  busy: boolean
  onPick: (project: string | null) => void
}) {
  const { selected, projects, busy, onPick } = props
  return (
    <div className="todo-sheet__picker">
      <Button kind="row" className="settings__row" disabled={busy} onClick={() => onPick(null)}>
        <span className="settings__row-name">None</span>
        {selected === null && (
          <span className="settings__row-end" data-tick="true" aria-hidden="true">
            {icon_done}
          </span>
        )}
      </Button>
      {projects.map((p) => (
        <Button
          key={p.id}
          kind="row"
          className="settings__row"
          disabled={busy}
          onClick={() => onPick(p.id)}
        >
          <span className="settings__row-name">{p.name}</span>
          {selected === p.id && (
            <span className="settings__row-end" data-tick="true" aria-hidden="true">
              {icon_done}
            </span>
          )}
        </Button>
      ))}
    </div>
  )
}

type DetailRowsProps = {
  one: TodoItem
  today: string
  project: BoardProject | undefined
  projects: readonly BoardProject[]
  board: BoardSession | undefined
  muted: boolean
  busy: boolean
  editing: 'due' | 'project' | null
  onEdit: (next: 'due' | 'project' | null) => void
  onRun: SaveAction
  onClose: () => void
  onChooseBoard: (board: string) => void
}

function BoardRows(props: {
  one: TodoItem
  board: BoardSession | undefined
  muted: boolean
  busy: boolean
  onRun: SaveAction
  onClose: () => void
  onChooseBoard: (board: string) => void
}) {
  const { one, board, muted, busy, onRun } = props
  if (one.board === null) return null
  return (
    <>
      {board !== undefined && (
        <li className="todo-sheet__row-wrap">
          <Button
            kind="row"
            className="settings__row"
            onClick={() => {
              props.onClose()
              chat_open_keep('draw', true)
              if (one.who !== null) chat_lane_keep(one.board!, one.who)
              props.onChooseBoard(one.board!)
            }}
          >
            <span className="settings__row-name">Chat</span>
            <span className="settings__row-value todo-sheet__value-action">Open</span>
            <span className="settings__row-end" aria-hidden="true">
              {icon_row_opens}
            </span>
          </Button>
        </li>
      )}
      <li className="todo-sheet__row-wrap">
        <Button
          kind="row"
          className="settings__row"
          disabled={busy}
          onClick={() => onRun(() => todo_mute_board(one.board!, !muted))}
        >
          <span className="settings__row-name">Board suggestions</span>
          <span className="settings__row-value">{muted ? 'Muted' : 'On'}</span>
          <span className="settings__row-end" aria-hidden="true">
            {icon_row_opens}
          </span>
        </Button>
      </li>
    </>
  )
}

function DetailRows(props: DetailRowsProps) {
  const { one, today, project, projects, board, muted, busy, editing, onEdit, onRun } = props
  const tone = one.due_date !== null ? due_tone(one.due_date, today) : null
  const due_text = one.due_date !== null ? due_label(one.due_date, today) : 'None'
  const due_class =
    tone === 'overdue'
      ? 'settings__row-value todo-sheet__value-overdue'
      : tone === 'soon'
        ? 'settings__row-value todo-sheet__value-soon'
        : 'settings__row-value'
  return (
    <ul className="todo-sheet__rows">
      <li className="todo-sheet__row-wrap">
        <Button
          kind="row"
          className="settings__row"
          aria-expanded={editing === 'due'}
          onClick={() => onEdit(editing === 'due' ? null : 'due')}
        >
          <span className="settings__row-name">Due</span>
          <span className={due_class}>{due_text}</span>
          <span className="settings__row-end" aria-hidden="true">
            {icon_row_opens}
          </span>
        </Button>
        {editing === 'due' && (
          <DuePicker
            item={one}
            today={today}
            busy={busy}
            onPick={(due_date) => {
              onEdit(null)
              onRun(() => todo_update({ id: one.id, due_date }))
            }}
          />
        )}
      </li>
      <li className="todo-sheet__row-wrap">
        <Button
          kind="row"
          className="settings__row"
          aria-expanded={editing === 'project'}
          onClick={() => onEdit(editing === 'project' ? null : 'project')}
        >
          <span className="settings__row-name">Project</span>
          <span className="settings__row-value">{project?.name ?? 'None'}</span>
          <span className="settings__row-end" aria-hidden="true">
            {icon_row_opens}
          </span>
        </Button>
        {editing === 'project' && (
          <ProjectPicker
            selected={one.project}
            projects={projects}
            busy={busy}
            onPick={(next) => {
              onEdit(null)
              onRun(() => todo_update({ id: one.id, project: next }))
            }}
          />
        )}
      </li>
      <BoardRows
        {...{ one, board, muted, busy, onRun }}
        onClose={props.onClose}
        onChooseBoard={props.onChooseBoard}
      />
    </ul>
  )
}

function detail_foot(one: TodoItem, busy: boolean, onRun: SaveAction) {
  if (one.status === 'suggested') {
    return (
      <div className="sheet-foot">
        <Button kind="quiet" disabled={busy} onClick={() => onRun(() => todo_skip(one.id), true)}>
          Skip
        </Button>
        <Button kind="main" disabled={busy} onClick={() => onRun(() => todo_keep(one.id), true)}>
          Keep
        </Button>
      </div>
    )
  }
  const next = one.status === 'done' ? 'open' : 'done'
  return (
    <div className="sheet-foot">
      <Button kind="danger" disabled={busy} onClick={() => onRun(() => todo_delete(one.id), true)}>
        Delete
      </Button>
      <Button
        kind="main"
        disabled={busy}
        onClick={() => onRun(() => todo_update({ id: one.id, status: next }), true)}
      >
        {one.status === 'done' ? 'Reopen' : 'Done'}
      </Button>
    </div>
  )
}

type DetailProps = {
  item: TodoItem | null
  projects: readonly BoardProject[]
  boards: readonly BoardSession[]
  muted_boards: readonly string[]
  onClose: () => void
  onChooseBoard: (board: string) => void
}

export function TodoDetailSheet(props: DetailProps) {
  const { item, projects, boards, muted_boards, onClose, onChooseBoard } = props
  const kept = useRef<TodoItem | null>(item)
  if (item !== null) kept.current = item
  const one = item ?? kept.current
  const side = use_media(ask_side_query)
  const [editing, editing_set] = useState<'due' | 'project' | null>(null)
  const [busy, busy_set] = useState(false)
  const [error, error_set] = useState<string | null>(null)
  useEffect(() => {
    editing_set(null)
    error_set(null)
  }, [item?.id])
  if (one === null) return null

  const board = one.board === null ? undefined : boards.find((b) => b.id === one.board)
  const project = one.project === null ? undefined : projects.find((p) => p.id === one.project)
  const muted = one.board !== null && muted_boards.includes(one.board)
  const who_line =
    one.who !== null ? (board ? `${one.who} in ${board_label(board)}` : one.who) : 'Added by you'
  const run: SaveAction = (fn, close_after = false) => {
    void (async () => {
      busy_set(true)
      error_set(null)
      const res = await fn()
      busy_set(false)
      if (!res.ok) return error_set(res.message ?? 'Could not save.')
      if (close_after) onClose()
    })()
  }
  const lead = (
    <div className="ask-sheet__by">
      <Disc who={one.who} />
      <span>{who_line}</span>
      <Button kind="close" className="ask-sheet__close" aria-label="Close" onClick={onClose} />
    </div>
  )
  return (
    <div className="ask-sheet">
      <BottomSheet
        open={item !== null}
        title={one.title}
        lead={lead}
        line={null}
        close={onClose}
        foot={detail_foot(one, busy, run)}
        pull={!side}
      >
        {one.note !== null && <p className="todo-sheet__note">{one.note}</p>}
        <DetailRows
          {...{ one, project, projects, board, muted, busy, editing, onClose, onChooseBoard }}
          today={today_iso()}
          onEdit={editing_set}
          onRun={run}
        />
        {error !== null && (
          <p className="todo__error" role="alert">
            {error}
          </p>
        )}
      </BottomSheet>
    </div>
  )
}

type NewFormProps = {
  title: string
  note: string
  due: string
  project: string
  projects: readonly BoardProject[]
  error: string | null
  onTitle: (v: string) => void
  onNote: (v: string) => void
  onDue: (v: string) => void
  onProject: (v: string) => void
  onSubmit: () => void
}

function TodoNewForm(props: NewFormProps) {
  return (
    <form
      className="todo-sheet__form"
      onSubmit={(e) => {
        e.preventDefault()
        props.onSubmit()
      }}
    >
      <label className="todo-sheet__field-label">
        <span>What needs doing</span>
        <input
          type="text"
          className="settings__field"
          placeholder="Order birthday cake for Saturday"
          value={props.title}
          maxLength={140}
          autoFocus
          onChange={(e) => props.onTitle(e.currentTarget.value)}
        />
      </label>
      <label className="todo-sheet__field-label">
        <span>Note</span>
        <textarea
          className="settings__field"
          placeholder="Optional context"
          value={props.note}
          maxLength={400}
          onChange={(e) => props.onNote(e.currentTarget.value)}
        />
      </label>
      <label className="todo-sheet__field-label">
        <span>Due date</span>
        <input
          type="date"
          className="settings__field"
          value={props.due}
          onChange={(e) => props.onDue(e.currentTarget.value)}
        />
      </label>
      {props.projects.length > 0 && (
        <label className="todo-sheet__field-label">
          <span>Project</span>
          <select
            className="settings__field"
            value={props.project}
            onChange={(e) => props.onProject(e.currentTarget.value)}
          >
            <option value="">None</option>
            {props.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {props.error !== null && <p className="todo__error" role="alert">{props.error}</p>}
    </form>
  )
}

type NewProps = {
  open: boolean
  default_project: string | null
  projects: readonly BoardProject[]
  onClose: () => void
}

export function TodoNewSheet({ open, default_project, projects, onClose }: NewProps) {
  const side = use_media(ask_side_query)
  const [title, title_set] = useState('')
  const [note, note_set] = useState('')
  const [due, due_set] = useState('')
  const [project, project_set] = useState<string>(default_project ?? '')
  const [busy, busy_set] = useState(false)
  const [error, error_set] = useState<string | null>(null)
  useEffect(() => {
    if (!open) return
    title_set('')
    note_set('')
    due_set('')
    project_set(default_project ?? '')
    error_set(null)
  }, [open, default_project])

  const submit = async () => {
    const cleaned = title.trim()
    if (cleaned === '') return error_set('Write what needs doing.')
    busy_set(true)
    error_set(null)
    const res = await todo_add({
      title: cleaned,
      note: note.trim() === '' ? null : note.trim(),
      due_date: due === '' ? null : due,
      project: project === '' ? null : project,
    })
    busy_set(false)
    if (!res.ok) return error_set(res.message)
    onClose()
  }

  const lead = (
    <div className="ask-sheet__by">
      <Button kind="close" className="ask-sheet__close" aria-label="Close" onClick={onClose} />
    </div>
  )
  const foot = (
    <div className="sheet-foot">
      <Button kind="quiet" disabled={busy} onClick={onClose}>
        Cancel
      </Button>
      <Button kind="main" disabled={busy || title.trim() === ''} onClick={() => void submit()}>
        Add
      </Button>
    </div>
  )
  return (
    <div className="ask-sheet">
      <BottomSheet
        {...{ open, lead, foot }}
        title="Add a to do"
        line={null}
        close={onClose}
        pull={!side}
      >
        <TodoNewForm
          {...{ title, note, due, project, projects, error }}
          onTitle={title_set}
          onNote={note_set}
          onDue={due_set}
          onProject={project_set}
          onSubmit={() => void submit()}
        />
      </BottomSheet>
    </div>
  )
}

export function TodoSheets(props: {
  enabled: boolean
  selected: TodoItem | null
  adding: boolean
  default_project: string | null
  projects: readonly BoardProject[]
  boards: readonly BoardSession[]
  muted_boards: readonly string[]
  onCloseDetail: () => void
  onCloseNew: () => void
  onChooseBoard: (board: string) => void
}) {
  if (!props.enabled) return null
  return (
    <>
      <TodoDetailSheet
        item={props.selected}
        projects={props.projects}
        boards={props.boards}
        muted_boards={props.muted_boards}
        onClose={props.onCloseDetail}
        onChooseBoard={props.onChooseBoard}
      />
      <TodoNewSheet
        open={props.adding}
        default_project={props.default_project}
        projects={props.projects}
        onClose={props.onCloseNew}
      />
    </>
  )
}
