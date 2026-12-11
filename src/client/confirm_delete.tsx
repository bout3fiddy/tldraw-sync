// The board asks before it deletes: what goes, by name, what becomes of it, and the press that
// deletes it, a rose word, as what cannot be undone is. Cancel has the focus, and Escape is
// Cancel. Keys pressed here go no further, so
// nothing under the question hears them.
//
// Cancel is focused once the question is open: React's autoFocus came while the dialog was still
// shut, and the open dialog then held the focus itself.

import { useEffect, useId, useRef } from 'react'
import { Button } from './button'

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
      <div className="sheet-foot">
        <Button ref={keep} kind="quiet" onClick={cancel}>
          Cancel
        </Button>
        <Button kind="danger" onClick={onConfirm}>
          {action}
        </Button>
      </div>
    </dialog>
  )
}
