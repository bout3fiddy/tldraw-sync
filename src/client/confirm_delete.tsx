// The board asks before it deletes: what goes, by name, what becomes of it, and the press that
// deletes it. Cancel has the focus, and Escape is Cancel. Keys pressed here go no further, so
// nothing under the question hears them.
//
// Cancel is focused once the question is open: React's autoFocus came while the dialog was still
// shut, and the open dialog then held the focus itself.

import { useEffect, useId, useRef } from 'react'
import { icon_delete } from './icons'

type Props = {
  title: string
  said: string

  // The words on the press that deletes, such as "Delete board".
  action: string
  onCancel(): void
  onConfirm(): void
}

export function ConfirmDelete({ title, said, action, onCancel, onConfirm }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const id = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    keep.current?.focus()
    return () => element?.close()
  }, [])

  const cancel = () => {
    dialog.current?.close()
    onCancel()
  }

  return (
    <dialog
      ref={dialog}
      className="rail__confirm"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-said`}
      onCancel={cancel}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <h3 id={`${id}-title`}>{title}</h3>
      <p id={`${id}-said`}>{said}</p>
      <div className="rail__confirm-buttons">
        <button ref={keep} className="rail__new" onClick={cancel}>
          Cancel
        </button>
        <button className="rail__new" onClick={onConfirm}>
          {icon_delete} {action}
        </button>
      </div>
    </dialog>
  )
}
