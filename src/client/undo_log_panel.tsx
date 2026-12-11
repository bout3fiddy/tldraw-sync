// The undo log on screen, only while the address ends in `#undo-log`. The lines sit in a
// field so they can be selected and copied by hand: a page loaded over plain HTTP, as the
// iPad's is, has no clipboard to write to.

import { useEffect, useState } from 'react'
import { useValue, type Editor } from 'tldraw'
import { undo_log_enabled, type UndoLog } from './undo_log'
import { Button } from './button'

// Whether the log is on. It follows the address, so adding or removing the ending takes effect
// without a reload, and reports to `log` only while it is on.
export function use_undo_log(log: UndoLog, editor: Editor | null, online: boolean): boolean {
  const [enabled, enabled_set] = useState(() => undo_log_enabled(window.location.hash))
  useEffect(() => {
    const read = () => enabled_set(undo_log_enabled(window.location.hash))
    window.addEventListener('hashchange', read)
    return () => window.removeEventListener('hashchange', read)
  }, [])
  useEffect(() => {
    log.attach(editor)
    log.enabled = enabled
    return () => {
      log.enabled = false
      log.attach(null)
    }
  }, [log, editor, enabled])
  useEffect(() => {
    log.connection(online)
  }, [log, online, enabled])
  return enabled
}

export function UndoLogPanel({ log }: { log: UndoLog }) {
  const lines = useValue('undo log lines', () => log.lines.get(), [log])
  return (
    <aside className="undo-log" aria-label="Undo log">
      <textarea
        className="undo-log__lines"
        aria-label="Undo log lines"
        readOnly
        rows={8}
        value={lines.join('\n')}
      />
      <Button kind="pill" className="undo-log__redraw" onClick={() => log.redraw()}>
        Redraw
      </Button>
    </aside>
  )
}
