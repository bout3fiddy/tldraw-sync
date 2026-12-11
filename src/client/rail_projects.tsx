// A project in the list of boards: a heading over its projects and boards. The heading is not a
// board, so it is never the chosen row. Its caret folds what it holds away; its name is the
// project's own link, and touched, the list stands in the project and the pen opens the
// project's page, as the person asked on 2026-12-10; held, it is moved by hand,
// and held and let go, it brings its menu (see rail_drag). Open, it makes a new board among its
// boards; folded, it says how many it holds. It is renamed or deleted from its menu. Deleting a
// project hands what it held to the project it was in, or leaves it at the top, in no project.

import { useRef, useState, type ReactNode, type RefObject } from 'react'
import { assert } from '../shared/assert'
import { projects_removed, type BoardProject } from '../shared/board_project'
import { board_name_clean } from '../shared/board_session'
import { board_name_length_max, type Role } from '../shared/constants'
import { menu_keys, use_menu_focus, use_menu_outside } from './board_actions'
import { project_delete, project_rename, projects_with, type SessionsState } from './board_sessions'
import { icon_delete, icon_fold, icon_plus, icon_rename } from './icons'
import { ConfirmDelete } from './confirm_delete'
import { mark_words, RailMark } from './rail_mark'
import { Fold, open_into_view } from './motion'
import { project_href } from './rail_stand'
import { Button } from './button'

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

  // Whether its menu is open, and asking to open or close it.
  menu_open: boolean
  onMenuOpen(open: boolean): void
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
  const link = useRef<HTMLAnchorElement>(null)

  const rename = async (name: string | null) => {
    editing_set(false)

    if (name === null || name === project.name) return

    const renamed = await project_rename(project.id, name)
    onProblem(renamed === null ? 'Not renamed: the computer did not answer.' : null)

    if (renamed !== null) sessions.file((all) => projects_with(all, renamed))
  }

  return (
    <section className="rail__project" aria-label={project.name} data-held={held || undefined}>
      <div
        className="rail__project-head"
        data-project={project.id}
        data-target={target || undefined}
      >
        <ProjectFold name={project.name} open={open} onToggle={onToggle} />
        {editing ? (
          <NameField initial={project.name} label="Project name" onDone={(n) => void rename(n)} />
        ) : (
          <ProjectOpen {...props} link={link} />
        )}
        {open && <ProjectNew name={project.name} creating={creating} onCreate={onCreate} />}
        <ProjectActions
          project={project}
          sessions={sessions}
          open={props.menu_open}
          link={link}
          onOpen={props.onMenuOpen}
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

type FoldProps = { name: string; open: boolean; onToggle(): void }

// The caret folds the project's boards away. Opened, it brings them into sight however low in
// the list the project was.
function ProjectFold({ name, open, onToggle }: FoldProps) {
  const toggle = (caret: HTMLElement) => {
    const section = caret.closest<HTMLElement>('.rail__project')
    assert(section !== null, 'a caret is in its project')

    if (!open) open_into_view(section)

    onToggle()
  }

  return (
    <Button
      kind="icon"
      className="rail__project-fold"
      aria-label={`Fold ${name}`}
      aria-expanded={open}
      onClick={(event) => toggle(event.currentTarget)}
    >
      <span className="rail__project-caret">{icon_fold}</span>
    </Button>
  )
}

type NewProps = { name: string; creating: boolean; onCreate(): void }

// Open, a project makes a new board among its boards; folded, it counts them instead.
function ProjectNew({ name, creating, onCreate }: NewProps) {
  return (
    <Button
      kind="icon"
      className="rail__project-new"
      aria-label={`New board in ${name}`}
      title={`New board in ${name}`}
      disabled={creating}
      onClick={onCreate}
    >
      {icon_plus}
    </Button>
  )
}

// The project's name, as its own link. Folded, it says how many boards it holds and what
// waits on them.
function ProjectOpen(props: SectionProps & { link: RefObject<HTMLAnchorElement> }) {
  const { role, project, open, count, unread, working, onStand } = props
  return (
    <a
      ref={props.link}
      className="rail__project-open"
      href={project_href(role, project.id)}
      draggable={false}
      aria-description="Hold for actions"
      aria-keyshortcuts="Shift+F10"
      onClick={(event) => {
        // A plain touch stands the list in the project; a modifier click opens its link.
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

        event.preventDefault()
        onStand()
      }}
    >
      <span className="rail__project-name">{project.name}</span>
      {!open && <span className="rail__project-count">{boards_text(count)}</span>}
      {!open && <RailMark unread={unread} working={working} />}
      {!open && <span className="visually-hidden">{mark_words({ unread, working })}</span>}
    </a>
  )
}

function boards_text(count: number): string {
  return `${count} ${count === 1 ? 'board' : 'boards'}`
}

type ActionsProps = {
  project: BoardProject
  sessions: SessionsState
  open: boolean
  onOpen(open: boolean): void

  // The project's name, which the focus goes back to as the menu is put away.
  link: RefObject<HTMLAnchorElement>
  onRename(): void
  onDeleted(): void
  onProblem(text: string | null): void
}

// The project's menu, under its heading. As a board's, it has no button of its own on show: a
// screen reader finds it at a button only it is given.
function ProjectActions(props: ActionsProps) {
  const { project, sessions, open, onOpen, link, onRename, onDeleted, onProblem } = props
  const button = useRef<HTMLButtonElement>(null)
  const { confirm, confirm_set, remove } = use_project_delete(project, link, onDeleted, onProblem)
  const menu = useRef<HTMLDivElement>(null)
  const label = `Actions for project ${project.name}`
  use_menu_outside(open ? menu : null, button, () => onOpen(false))
  use_menu_focus(menu, open)

  return (
    <>
      <button
        type="button"
        className="visually-hidden"
        ref={button}
        tabIndex={-1}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => onOpen(!open)}
      />
      <Fold open={open} className="rail__menu-fold">
        <div
          role="menu"
          className="rail__menu"
          aria-label={label}
          ref={menu}
          onClick={() => onOpen(false)}
          onKeyDown={(event) =>
            menu_keys(event, () => {
              onOpen(false)
              link.current?.focus()
            })
          }
        >
          <Button kind="row" role="menuitem" tabIndex={-1} onClick={onRename}>
            {icon_rename} Rename
          </Button>
          <Button kind="row" role="menuitem" tabIndex={-1} onClick={() => confirm_set(true)}>
            {icon_delete} Delete project
          </Button>
        </div>
      </Fold>
      {confirm && (
        <ConfirmDelete
          title={`Delete the project “${project.name}”?`}
          said={kept_text(project, sessions.projects)}
          action="Delete project"
          onConfirm={() => void remove()}
          onCancel={() => {
            confirm_set(false)
            link.current?.focus()
          }}
        />
      )}
    </>
  )
}

// Deleting a project, once the person has confirmed it in a dialog of its own.
function use_project_delete(
  project: BoardProject,
  link: RefObject<HTMLAnchorElement>,
  onDeleted: () => void,
  onProblem: (text: string | null) => void,
) {
  const [confirm, confirm_set] = useState(false)
  const remove = async () => {
    confirm_set(false)
    const deleted = await project_delete(project)
    onProblem(deleted ? null : 'Project not deleted. Check the list and try again.')

    if (deleted) onDeleted()
    else link.current?.focus()
  }
  return { confirm, confirm_set, remove }
}

// Where what a deleted project holds goes: up to the project it is in, or to the top.
function kept_text(project: BoardProject, projects: readonly BoardProject[]): string {
  const above = projects.find((one) => one.id === project.parent)

  if (above !== undefined) return `What it holds goes to ${above.name}.`

  const inner = projects.some((one) => one.parent === project.id)
  return inner ? 'Its boards are kept, in no project, and its projects go to the top.'
    : 'Its boards are kept, in no project.'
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
