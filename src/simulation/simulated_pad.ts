// A simulated iPad: a sync client with tldraw's own history manager and the board's shared
// Undo history installed on it, exactly as the drawing page installs it on an editor. Only
// what the history asks of an editor exists here; there is no canvas and no tool.

import { HistoryManager, type Editor, type TLRecord } from 'tldraw'
import { native_history_create, type Revert } from '../client/native_history'
import type { Flow } from '../client/native_history_flow'
import { assert } from '../shared/assert'
import type { SimulatedClient } from './simulated_client'

type Marking = { _mark(id: string): void }

export class SimulatedPad {
  notices_count = 0
  private gestures_count = 0
  private readonly editor: Editor
  private readonly history: HistoryManager<TLRecord>
  private readonly installed: { uninstall: () => void; flow: () => Flow }

  // Made once the client has loaded the board, as an editor is: what loading put in the store
  // is not a step of the person's.
  constructor(readonly client: SimulatedClient, revert: Revert) {
    assert(client.loaded, 'a pad edits a board it has loaded')
    const history = new HistoryManager<TLRecord>({ store: client.store })
    const fake = {
      store: client.store,
      complete: () => fake,
      history,
      undo: () => (history.undo(), fake),
      redo: () => (history.redo(), fake),
      getCanUndo: () => history.getNumUndos() > 0,
      getCanRedo: () => history.getNumRedos() > 0,
    }
    this.history = history
    this.editor = fake as unknown as Editor
    this.installed = native_history_create(this.editor, revert, () => {
      this.notices_count += 1
    })
  }

  // One gesture: a stopping point, then the writes, as the editor's tools make them.
  person(change: () => void): void {
    this.gestures_count += 1
    ;(this.history as unknown as Marking)._mark(`gesture ${this.gestures_count}`)
    change()
  }

  // A tap on Undo or Redo, if the button is live. Returns whether it was.
  tap(direction: 'undo' | 'redo'): boolean {
    const live = direction === 'undo' ? this.editor.getCanUndo() : this.editor.getCanRedo()

    if (!live) return false

    if (direction === 'undo') this.editor.undo()
    else this.editor.redo()

    return true
  }

  flow(): Flow {
    return this.installed.flow()
  }

  close(): void {
    this.installed.uninstall()
  }
}
