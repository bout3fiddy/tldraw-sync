// A project in the list of boards: a heading over its boards. The heading is not a board, so it
// is never the chosen row: it only folds its boards away, makes a new one among them, and is
// renamed or deleted. Deleting a project leaves its boards in the list, in no project.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { BoardProject } from '../shared/board_project'
import { board_default_id, board_name_clean, type BoardSession } from '../shared/board_session'
import { board_name_length_max } from '../shared/constants'
import { menu_keys, use_menu_outside } from './board_actions'
import type { BoardMenuItem } from './board_menu'
import {
  project_delete,
  project_keep,
  project_rename,
  projects_refiled,
  projects_with,
  session_move,
  type SessionsState,
} from './board_sessions'
import { icon_actions, icon_delete, icon_fold, icon_plus, icon_rename } from './icons'

type SectionProps = {
  project: BoardProject
  open: boolean
  sessions: SessionsState
  creating: boolean
  onToggle(): void
  onCreate(): void
  onProblem(text: string | null): void
  children: ReactNode
}

export function ProjectSection(props: SectionProps) {
  const { project, open, sessions, creating, onToggle, onCreate, onProblem, children } = props
  const [editing, editing_set] = useState(false)
  const count = project.boards.length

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
        {editing ? (
          <NameField initial={project.name} label="Project name" onDone={(n) => void rename(n)} />
        ) : (
          <button
            type="button"
            className="rail__project-fold"
            aria-expanded={open}
            onClick={onToggle}
          >
            <span className="rail__project-caret">{icon_fold}</span>
            <span className="rail__project-name">{project.name}</span>
            {!open && <span className="rail__project-count">{count}</span>}
          </button>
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
          onRename={() => editing_set(true)}
          onDeleted={() => sessions.file((all) => all.filter((p) => p.id !== project.id))}
          onProblem={onProblem}
        />
      </div>
      {open && count === 0 && <p className="rail__problem">No boards in this project yet.</p>}
      {open && count > 0 && <ul className="rail__list">{children}</ul>}
    </section>
  )
}

type ActionsProps = {
  project: BoardProject
  onRename(): void
  onDeleted(): void
  onProblem(text: string | null): void
}

function ProjectActions({ project, onRename, onDeleted, onProblem }: ActionsProps) {
  const [open, open_set] = useState(false)
  const [confirm, confirm_set] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const label = `Actions for project ${project.name}`
  use_menu_outside(open ? menu : null, button, () => open_set(false))
  useEffect(() => {
    if (open) menu.current?.querySelector('button')?.focus()
  }, [open])

  const remove = async () => {
    confirm_set(false)
    const deleted = await project_delete(project)
    onProblem(deleted ? null : 'Project not deleted. Check the list and try again.')

    if (deleted) onDeleted()
    else button.current?.focus()
  }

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
      {open && (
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
          <button role="menuitem" tabIndex={-1} onClick={onRename}>
            {icon_rename} Rename
          </button>
          <button role="menuitem" tabIndex={-1} onClick={() => confirm_set(true)}>
            {icon_delete} Delete project
          </button>
        </div>
      )}
      {confirm && (
        <ProjectDeleteDialog
          project={project}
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

type DialogProps = { project: BoardProject; onCancel(): void; onConfirm(): void }

function ProjectDeleteDialog({ project, onCancel, onConfirm }: DialogProps) {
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
      <p id="project-delete-description">Its boards are kept, in no project.</p>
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

// What a board's own menu offers about projects: keep it on top of its own, and one Move row
// that opens the places it can go. The first board stays in no project.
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

  const keep = async (kept: string | null) => {
    if (current === null) return

    const project = await project_keep(current.id, kept)
    onProblem(project === null ? 'Not changed. Check the list and try again.' : null)

    if (project !== null) sessions.file((all) => projects_with(all, project))
  }

  const place = (label: string, to: string | null): BoardMenuItem => ({
    label,
    run: () => void move(to),
    disabled: false,
    stay: true,
  })
  const places = sessions.projects
    .filter((project) => project.id !== from)
    .map((project) => place(project.name, project.id))

  if (current !== null) places.push(place('No project', null))

  const items: BoardMenuItem[] = []

  if (current !== null) {
    const kept = current.kept === session.id
    items.push({
      label: kept ? 'Stop keeping on top' : 'Keep on top',
      run: () => void keep(kept ? null : session.id),
      disabled: false,
      stay: true,
    })
  }

  if (places.length > 0) {
    items.push({ label: 'Move', run: () => {}, disabled: false, stay: true, choices: places })
  }

  return items
}
