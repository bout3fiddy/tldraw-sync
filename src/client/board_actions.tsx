import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { board_label, type BoardSession } from '../shared/board_session'
import type { BoardMenuItem } from './board_menu'
import { session_delete } from './board_sessions'
import { icon_delete, icon_packs, icon_prompt, icon_rename } from './icons'
import { BoardPacks } from './board_packs'
import { use_features } from './features_data'
import { BoardPrompt } from './board_prompt'
import { ConfirmDelete } from './confirm_delete'
import { Fold, open_into_view } from './motion'
import { Button } from './button'

type Props = {
  session: BoardSession

  // The board on screen's own actions, offered by its page; empty for every other board.
  extra: readonly BoardMenuItem[]

  // Whether the menu is open, and asking to open or close it: the list keeps one open at most.
  open: boolean
  onOpen(open: boolean): void

  // The board's link, which the focus goes back to as the menu is put away.
  link: RefObject<HTMLAnchorElement>
  onRename(): void
  onRemove(id: string): void
  onError(): void
  onExtra(): void

  // The row itself: the board's link and what waits on it.
  children: ReactNode
}

// The sheets a board's menu opens over the page. Its end is asked in a dialog of its own.
const sheets: Partial<Record<MenuAction, typeof BoardPrompt>> = {
  prompt: BoardPrompt,
  packs: BoardPacks,
}

// A board's row, and its menu under it. The row carries no button for the menu: it is the
// row's second thing, brought by a hold, a right-click or Shift+F10 (see rail_drag), and a
// screen reader finds it at a button only it is given. A plain or modifier click on the link
// still opens the board.
export function BoardActions(props: Props) {
  const { session, extra, open, onOpen, link, onRename, onRemove, onError, onExtra } = props
  const [asking, asking_set] = useState<'delete' | 'prompt' | 'packs' | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const { busy, remove } = use_board_delete(link, onRemove, onError)
  const Sheet = sheets[asking ?? 'delete']
  use_menu_focus(menu, open)

  const dismiss = () => {
    onOpen(false)
    link.current?.focus()
  }
  const settle = () => {
    asking_set(null)
    link.current?.focus()
  }
  const pick = (action: MenuAction) => {
    onOpen(false)

    if (action === 'rename') onRename()
    else asking_set(action)
  }

  return (
    <>
      <div className="rail__row">
        {props.children}
        <button
          type="button"
          className="visually-hidden"
          ref={button}
          tabIndex={-1}
          aria-label={`Actions for ${board_label(session)}`}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={busy}
          onClick={() => onOpen(!open)}
        />
      </div>
      <Fold open={open} className="rail__menu-fold">
        <ActionMenu
          session={session}
          extra={extra}
          menu={menu}
          trigger={button}
          onOutside={() => onOpen(false)}
          onDismiss={dismiss}
          onPick={pick}
          onExtra={(item) => {
            onOpen(false)
            onExtra()
            item.run()
          }}
        />
      </Fold>
      {asking === 'delete' && (
        <ConfirmDelete
          {...board_delete_said(session)}
          onConfirm={() => {
            asking_set(null)
            void remove(session)
          }}
          onCancel={settle}
        />
      )}
      {Sheet !== undefined && <Sheet session={session} onClose={settle} />}
    </>
  )
}

// What the board asks before a board is deleted.
const board_delete_said = (session: BoardSession) => ({
  title: `Delete “${board_label(session)}”?`,
  said: 'This deletes the board and its contents. It cannot be undone.',
  action: 'Delete board',
})

// Deletes a confirmed board: busy while the board answers, then focus goes where the row was.
function use_board_delete(
  link: RefObject<HTMLAnchorElement>,
  onRemove: (id: string) => void,
  onError: () => void,
) {
  const [busy, busy_set] = useState(false)
  const remove = async (selected: BoardSession) => {
    const rail = link.current?.closest('aside')
    busy_set(true)
    const removed = await session_delete(selected)
    busy_set(false)

    if (removed) onRemove(selected.id)
    else onError()

    restore_focus(rail, removed ? null : link.current)
  }
  return { busy, remove }
}

// Once React removes the row, restore keyboard focus without stealing it from a new choice.
function restore_focus(rail: HTMLElement | null | undefined, row: HTMLAnchorElement | null) {
  window.requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return

    const next = row ?? rail?.querySelector<HTMLAnchorElement>('[aria-current="page"]')
    const target = next ?? rail?.querySelector<HTMLButtonElement>('.rail__new')
    target?.focus()
  })
}

// What a board's menu offers of its own: its name, its words to its agents, its end.
type MenuAction = 'rename' | 'prompt' | 'packs' | 'delete'

type MenuProps = {
  session: BoardSession
  extra: readonly BoardMenuItem[]
  menu: RefObject<HTMLDivElement>
  trigger: RefObject<HTMLButtonElement>
  onOutside(): void
  onDismiss(): void
  onPick(action: MenuAction): void
  onExtra(item: BoardMenuItem): void
}

function ActionMenu(props: MenuProps) {
  const { session, extra, menu, trigger, onOutside, onDismiss, onPick, onExtra } = props
  use_menu_outside(menu, trigger, onOutside)
  const flags = use_features()

  return (
    <div
      role="menu"
      className="rail__menu"
      aria-label={`Actions for ${board_label(session)}`}
      ref={menu}
      onKeyDown={(event) => menu_keys(event, onDismiss)}
    >
      <Button kind="row" role="menuitem" tabIndex={-1} onClick={() => onPick('rename')}>
        {icon_rename} Rename
      </Button>
      <Button kind="row" role="menuitem" tabIndex={-1} onClick={() => onPick('prompt')}>
        {icon_prompt} Prompt
      </Button>
      {flags?.packs === true && (
        <Button kind="row" role="menuitem" tabIndex={-1} onClick={() => onPick('packs')}>
          {icon_packs} Packs
        </Button>
      )}
      {extra.map((item) => (
        <Button
          kind="row"
          key={item.label}
          role="menuitem"
          tabIndex={-1}
          disabled={item.disabled}
          onClick={() => onExtra(item)}
        >
          {item.label}
        </Button>
      ))}
      <Button kind="row" role="menuitem" tabIndex={-1} onClick={() => onPick('delete')}>
        {icon_delete} Delete
      </Button>
    </div>
  )
}

// Each time a menu opens, even turning back as it folds away, it takes the focus, and the list
// it opens in follows it into sight as it grows. The focus scrolls nothing itself: the last
// board's menu opened below the list's foot, out of sight, and the person could not reach it.
export function use_menu_focus(menu: RefObject<HTMLDivElement>, open: boolean): void {
  useEffect(() => {
    const element = menu.current

    if (!open || element === null) return

    open_into_view(element.closest<HTMLElement>('.fold') ?? element)
    element.querySelector('button')?.focus({ preventScroll: true })
  }, [menu, open])
}

// A press or a focus anywhere but the menu and its button closes the menu. A null menu is
// one that is not open.
export function use_menu_outside(
  menu: RefObject<HTMLDivElement> | null,
  trigger: RefObject<HTMLButtonElement>,
  onOutside: () => void,
): void {
  const close = useRef(onOutside)
  close.current = onOutside
  useEffect(() => {
    if (menu === null) return

    const outside = (event: Event) => {
      const target = event.target

      if (!(target instanceof Node) || menu.current?.contains(target)) return

      if (!trigger.current?.contains(target)) close.current()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
    }
  }, [menu, trigger])
}

export function menu_keys(event: KeyboardEvent<HTMLDivElement>, dismiss: () => void) {
  const key = event.key

  if (key === 'Escape' || key === 'Tab') {
    if (key === 'Escape') event.preventDefault()

    event.stopPropagation()
    return dismiss()
  }

  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return

  event.preventDefault()
  const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')
  const count = buttons.length
  const current = Array.prototype.indexOf.call(buttons, event.target) as number

  if (count === 0 || current < 0) return

  const step = key === 'ArrowUp' ? -1 : 1
  const next = key === 'Home' ? 0 : key === 'End' ? count - 1 : (current + count + step) % count
  buttons[next]!.focus()
}
