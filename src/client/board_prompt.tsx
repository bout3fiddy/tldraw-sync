// A board's own words to its agents: what the board is for and how its people like things done,
// kept in the board's folder on the Mac, where its agents read and add to them. Opened from the
// board's menu, over the page; Escape or Done puts it away.

import { useEffect, useId, useRef, useState } from 'react'
import { board_label, type BoardSession } from '../shared/board_session'
import { board_prompt_length_max, board_prompt_read, board_prompt_write } from './settings_data'
import { Button } from './button'
import { KeptField } from './settings_parts'
import './settings_page.css'

type Props = { session: BoardSession; onClose: () => void }

export function BoardPrompt({ session, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [kept, kept_set] = useState<string | null>(null)
  const id = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  useEffect(() => {
    let stopped = false
    void board_prompt_read(session.id).then((text) => {
      if (!stopped) kept_set(text ?? '')
    })
    return () => {
      stopped = true
    }
  }, [session.id])
  return (
    <dialog
      ref={dialog}
      className="rail__confirm board-prompt"
      aria-labelledby={id}
      onCancel={onClose}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <h3 id={id}>{board_label(session)}</h3>
      {kept !== null && (
        <KeptField
          label="Board prompt"
          placeholder="What this board's agents should know"
          length_max={board_prompt_length_max}
          kept={kept}
          save={(text, base) => board_prompt_write(session.id, text, base)}
        />
      )}
      <div className="sheet-foot">
        <Button kind="main" onClick={onClose}>
          Done
        </Button>
      </div>
    </dialog>
  )
}
