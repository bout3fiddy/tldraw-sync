// A project in the list of boards: a heading over its projects and boards. The heading is not a
// board, so it is never the chosen row. Its caret folds what it holds away; its name is the
// project's own link, and touched, the list stands in the project. It makes a new board among
// its boards, and is renamed, moved into another project or to the top, or deleted. Deleting a
// project hands what it held to the project it was in, or leaves it at the top, in no project.

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  project_height,
  project_path,
  projects_ordered,
  projects_removed,
  projects_within,
  type BoardProject,
} from '../shared/board_project'
import { board_default_id, board_name_clean, type BoardSession } from '../shared/board_session'
import { board_name_length_max, project_depth_max, type Role } from '../shared/constants'
import { menu_keys, use_menu_outside } from './board_actions'
import type { BoardMenuItem } from './board_menu'
import {
  project_delete,
  project_move,
  project_rename,
  projects_refiled,
  projects_with,
  session_move,
  type SessionsState,
} from './board_sessions'
import {
  icon_actions,
  icon_delete,
  icon_fold,
  icon_plus,
  icon_rename,
  icon_step_next,
} from './icons'
import { mark_words, RailMark } from './rail_mark'
import { Fold } from './motion'
import { project_href } from './rail_stand'

type SectionProps = {
  role: Role
  project: BoardProject
  open: boolean

  // The boards in it and in the projects inside it, and whether it holds nothing at all.
  count: number
  empty: boolean

  // Answers not yet read on this device, on all the project's boards together.
  unread: number

  // Whether an agent is at work on any of them.
  working: boolean
  sessions: SessionsState
  creating: boolean
  onToggle(): void
  onStand(): void
  onCreate(): void
  onProblem(text: string | null): void
  children: ReactNode
}

export function ProjectSection(props: SectionProps) {
  const { project, open, empty, sessions, creating } = props
  const { onToggle, onCreate, onProblem, children } = props
  const [editing, editing_set] = useState(false)

  const rename = async (name: string | null) => {
    editing_set(false)

    if (name === null || name === project.name) return

    const renamed = await project_rename(project.id, name)
    onProblem(renamed === null ? 'Not renamed: the Mac did not answer.' : null)

    if (renamed !== null) sessions.file((all) => projects_with(all, renamed))
  }

  return (
    <section className="rail__project" aria-label={project.name}>
      <div className="rail__project-head">
        <button
          type="button"
          className="rail__project-fold"
          aria-label={`Fold ${project.name}`}
          aria-expanded={open}
          onClick={onToggle}
        >
          <span className="rail__project-caret">{icon_fold}</span>
        </button>
        {editing ? (
          <NameField initial={project.name} label="Project name" onDone={(n) => void rename(n)} />
        ) : (
          <ProjectOpen {...props} />
        )}
        <button
          type="button"
          className="rail__options"
          aria-label={`New board in ${project.name}`}
          title={`New board in ${project.name}`}
          disabled={creating}
          onClick={onCreate}
        >
          {icon_plus}
        </button>
        <ProjectActions
          project={project}
          sessions={sessions}
          onRename={() => editing_set(true)}
          onDeleted={() => sessions.file((all) => projects_removed(all, project.id))}
          onProblem={onProblem}
        />
      </div>
      <Fold open={open}>
        {empty ? <p className="rail__problem">No boards in this project yet.</p> : children}
      </Fold>
    </section>
  )
}

// The project's name, as its own link. Folded, it says how many boards it holds and what
// waits on them.
function ProjectOpen(props: SectionProps) {
  const { role, project, open, count, unread, working, onStand } = props
  return (
    <a
      className="rail__project-open"
      href={project_href(role, project.id)}
      onClick={(event) => {
        // A plain touch stands the list in the project; a modifier click opens its link.
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

        event.preventDefault()
        onStand()
      }}
    >
      <span className="rail__project-name">{project.name}</span>
      {!open && <span className="rail__project-count">{count}</span>}
      {!open && <RailMark unread={unread} working={working} />}
      {!open && <span className="visually-hidden">{mark_words({ unread, working })}</span>}
    </a>
  )
}

type ActionsProps = {
  project: BoardProject
  sessions: SessionsState
  onRename(): void
  onDeleted(): void
  onProblem(text: string | null): void
}

function ProjectActions({ project, sessions, onRename, onDeleted, onProblem }: ActionsProps) {
  const [open, open_set] = useState(false)
  const [moving, moving_set] = useState(false)
  const places = project_places(project, sessions, onProblem)
  const button = useRef<HTMLButtonElement>(null)
  const { confirm, confirm_set, remove } = use_project_delete(project, button, onDeleted, onProblem)
  const menu = useRef<HTMLDivElement>(null)
  const label = `Actions for project ${project.name}`
  use_menu_outside(open ? menu : null, button, () => open_set(false))
  useEffect(() => {
    if (open) menu.current?.querySelector('button')?.focus()
    else moving_set(false)
  }, [open, moving])

  return (
    <>
      <button
        type="button"
        className="rail__options"
        ref={button}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => open_set(!open)}
      >
        {icon_actions}
      </button>
      <Fold open={open} className="rail__menu-fold">
        <div
          role="menu"
          className="rail__menu"
          aria-label={label}
          ref={menu}
          onClick={() => open_set(false)}
          onKeyDown={(event) =>
            menu_keys(event, () => {
              open_set(false)
              button.current?.focus()
            })
          }
        >
          <ProjectRows
            places={places}
            moving={moving}
            onMove={() => moving_set(true)}
            onRename={onRename}
            onDelete={() => confirm_set(true)}
          />
        </div>
      </Fold>
      {confirm && (
        <ProjectDeleteDialog
          project={project}
          projects={sessions.projects}
          onConfirm={() => void remove()}
          onCancel={() => {
            confirm_set(false)
            button.current?.focus()
          }}
        />
      )}
    </>
  )
}

// Deleting a project, once the person has confirmed it in a dialog of its own.
function use_project_delete(
  project: BoardProject,
  button: RefObject<HTMLButtonElement>,
  onDeleted: () => void,
  onProblem: (text: string | null) => void,
) {
  const [confirm, confirm_set] = useState(false)
  const remove = async () => {
    confirm_set(false)
    const deleted = await project_delete(project)
    onProblem(deleted ? null : 'Project not deleted. Check the list and try again.')

    if (deleted) onDeleted()
    else button.current?.focus()
  }
  return { confirm, confirm_set, remove }
}

type RowsProps = {
  places: readonly { label: string; run: () => void }[]
  moving: boolean
  onMove(): void
  onRename(): void
  onDelete(): void
}

// The rows of a project's menu. Its Move row opens the places the project can go, in place of
// the other rows, as a board's does.
function ProjectRows({ places, moving, onMove, onRename, onDelete }: RowsProps) {
  if (moving) {
    return places.map(({ label, run }) => (
      <button key={label} role="menuitem" tabIndex={-1} onClick={run}>
        <span className="rail__menu-label">{label}</span>
      </button>
    ))
  }

  return (
    <>
      <button role="menuitem" tabIndex={-1} onClick={onRename}>
        {icon_rename} Rename
      </button>
      {places.length > 0 && (
        <button
          role="menuitem"
          tabIndex={-1}
          aria-haspopup="menu"
          onClick={(event) => {
            event.stopPropagation()
            onMove()
          }}
        >
          <span className="rail__menu-label">Move</span>
          {icon_step_next}
        </button>
      )}
      <button role="menuitem" tabIndex={-1} onClick={onDelete}>
        {icon_delete} Delete project
      </button>
    </>
  )
}

type DialogProps = {
  project: BoardProject
  projects: readonly BoardProject[]
  onCancel(): void
  onConfirm(): void
}

// Where what a deleted project holds goes: up to the project it is in, or to the top.
function kept_text(project: BoardProject, projects: readonly BoardProject[]): string {
  const above = projects.find((one) => one.id === project.parent)

  if (above !== undefined) return `What it holds goes to ${above.name}.`

  const inner = projects.some((one) => one.parent === project.id)
  return inner ? 'Its boards are kept, in no project, and its projects go to the top.'
    : 'Its boards are kept, in no project.'
}

function ProjectDeleteDialog({ project, projects, onCancel, onConfirm }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="rail__confirm"
      aria-labelledby="project-delete-title"
      aria-describedby="project-delete-description"
      onCancel={onCancel}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <h3 id="project-delete-title">Delete the project “{project.name}”?</h3>
      <p id="project-delete-description">{kept_text(project, projects)}</p>
      <div className="rail__confirm-buttons">
        <button className="rail__new" onClick={onCancel} autoFocus>
          Cancel
        </button>
        <button className="rail__new" onClick={onConfirm}>
          {icon_delete} Delete project
        </button>
      </div>
    </dialog>
  )
}

type NameProps = {
  initial: string
  label: string
  placeholder?: string

  // The clean name to save, or null to keep things as they are.
  onDone(name: string | null): void
}

// Enter or leaving the field saves; Escape, or a name left empty, keeps things as they are.
export function NameField({ initial, label, placeholder, onDone }: NameProps) {
  const [draft, draft_set] = useState(initial)
  const done = useRef(false)

  const finish = (save: boolean) => {
    if (done.current) return

    done.current = true
    onDone(save ? board_name_clean(draft, board_name_length_max) : null)
  }

  return (
    <form
      className="rail__rename-form"
      onSubmit={(event) => {
        event.preventDefault()
        finish(true)
      }}
    >
      <input
        className="rail__input"
        aria-label={label}
        value={draft}
        maxLength={board_name_length_max}
        autoFocus
        enterKeyHint="done"
        placeholder={placeholder}
        onChange={(event) => draft_set(event.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return

          event.stopPropagation()
          finish(false)
        }}
      />
    </form>
  )
}

// What a board's own menu offers about projects: one Move row that opens the places it can
// go. The first board stays in no project.
export function filing_items(
  session: BoardSession,
  sessions: SessionsState,
  onProblem: (text: string | null) => void,
): BoardMenuItem[] {
  if (session.id === board_default_id) return []

  const current = sessions.projects.find((project) => project.boards.includes(session.id)) ?? null
  const from = current?.id ?? null

  const move = async (to: string | null) => {
    const moved = await session_move(session.id, to, from)
    onProblem(moved ? null : 'Not moved. Check the list and try again.')

    if (moved) sessions.file((all) => projects_refiled(all, session.id, to))
  }

  const place = (label: string, to: string | null): BoardMenuItem => ({
    label,
    run: () => void move(to),
    disabled: false,
    stay: true,
  })
  const places = projects_ordered(sessions.projects)
    .filter((project) => project.id !== from)
    .map((project) => place(place_name(sessions.projects, project), project.id))

  if (current !== null) places.push(place('No project', null))

  if (places.length === 0) return []

  return [{ label: 'Move', run: () => {}, disabled: false, stay: true, choices: places }]
}

// A place in a menu of places: a project by its name, after the names of the projects it is in.
function place_name(projects: readonly BoardProject[], project: BoardProject): string {
  return project_path(projects, project.id)
    .map((one) => one.name)
    .join(' › ')
}

// Where a project can be moved: to the top from inside another, and into any project that is
// not itself, not inside it, and deep enough to hold what it holds.
function project_places(
  project: BoardProject,
  sessions: SessionsState,
  onProblem: (text: string | null) => void,
): { label: string; run: () => void }[] {
  const { projects } = sessions
  const from = project.parent ?? null
  const within = projects_within(projects, project.id)
  const height = project_height(projects, project.id)

  const move = async (to: string | null) => {
    const moved = await project_move(project.id, to, from)
    onProblem(moved === null ? 'Not moved. Check the list and try again.' : null)

    if (moved !== null) sessions.file((all) => projects_with(all, moved))
  }

  const fits = (place: BoardProject) =>
    !within.has(place.id) &&
    place.id !== from &&
    project_path(projects, place.id).length + height <= project_depth_max
  const places = projects_ordered(projects)
    .filter(fits)
    .map((place) => ({ label: place_name(projects, place), run: () => void move(place.id) }))

  if (from !== null) places.unshift({ label: 'Top', run: () => void move(null) })

  return places
}
