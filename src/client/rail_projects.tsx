// A project in the list of boards: a heading over its projects and boards. The heading is not a
// board, so it is never the chosen row. Its caret folds what it holds away; its name is the
// project's own link, and touched, the list stands in the project; held, it is moved by hand
// (see rail_drag). It makes a new board among its boards, and is renamed or deleted. Deleting a
// project hands what it held to the project it was in, or leaves it at the top, in no project.

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { projects_removed, type BoardProject } from '../shared/board_project'
import { board_name_clean } from '../shared/board_session'
import { board_name_length_max, type Role } from '../shared/constants'
import { menu_keys, use_menu_outside } from './board_actions'
import { project_delete, project_rename, projects_with, type SessionsState } from './board_sessions'
import { icon_actions, icon_delete, icon_fold, icon_plus, icon_rename } from './icons'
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

  // While something is held: whether it is this project, whether it would go in at the top of
  // this one, and the held one, shown under the name while this one is folded and holds it.
  held: boolean
  target: boolean
  carried: ReactNode
  sessions: SessionsState
  creating: boolean
  onToggle(): void
  onStand(): void
  onCreate(): void
  onProblem(text: string | null): void
  children: ReactNode
}

export function ProjectSection(props: SectionProps) {
  const { project, open, empty, sessions, creating, held, target, carried } = props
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
    <section className="rail__project" aria-label={project.name} data-held={held || undefined}>
      <div
        className="rail__project-head"
        data-project={project.id}
        data-target={target || undefined}
      >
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
      {!open && carried}
      <Fold open={open}>
        {empty ? (
          <p className="rail__problem" data-glide={project.id}>
            No boards in this project yet.
          </p>
        ) : (
          children
        )}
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
      draggable={false}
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
  const button = useRef<HTMLButtonElement>(null)
  const { confirm, confirm_set, remove } = use_project_delete(project, button, onDeleted, onProblem)
  const menu = useRef<HTMLDivElement>(null)
  const label = `Actions for project ${project.name}`
  use_menu_outside(open ? menu : null, button, () => open_set(false))
  useEffect(() => {
    if (open) menu.current?.querySelector('button')?.focus()
  }, [open])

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
          <button role="menuitem" tabIndex={-1} onClick={onRename}>
            {icon_rename} Rename
          </button>
          <button role="menuitem" tabIndex={-1} onClick={() => confirm_set(true)}>
            {icon_delete} Delete project
          </button>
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
