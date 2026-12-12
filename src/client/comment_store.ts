// One board's unsent comments on this device, where the canvas and the chat both reach them:
// the canvas shows and edits them, and the chat, which owns the page's one durable request,
// sends them. Kept in this device's storage, so a reload or a closed tab loses none.

import { atom, type Editor, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import type { CropDraft } from '../shared/chat_crop'
import type { Selection } from '../shared/chat_selection'
import { comments_ids, comments_text, type ShapeComment } from '../shared/shape_comments'
import { selection_of, SendError } from './chat_delivery'
import type { AsideOutcome } from './chat_state'
import { comment_ghost_crop } from './comment_crop'
import {
  comment_index,
  comment_write,
  comments_fit,
  comments_live,
  drafts_empty,
  drafts_parse,
  drafts_reconciled,
  drafts_sent,
  pinned_max,
  refusal_full,
  type Drafts,
  type Pinned,
} from './comment_drafts'
import { page_generation } from './page_generation'
import { stroke_keep_max, type EphemeralStroke } from './stroke_pick'

// How the chat sends for the canvas, and why it cannot just now.
export type CommentPort = {
  readonly reason: string | null
  readonly send: (
    text: string,
    selection: Selection,
    begun: (request_id: string) => void,
    crop?: CropDraft,
  ) => Promise<AsideOutcome>
}

type Store = Pick<Storage, 'getItem' | 'setItem'>

const flash_ms = 1600
const waiting_ms = 6000

// The comment whose box is open: one already made, or a new one on these shapes.
export type Open = {
  readonly key: string
  readonly ids: readonly string[]
  readonly ordered?: boolean
  readonly strokes?: readonly EphemeralStroke[]
}

export class CommentStore {
  readonly drafts = atom<Drafts>('comment drafts', drafts_empty)
  readonly open = atom<Open | null>('comment open', null)
  readonly port = atom<CommentPort | null>('comment port', null)

  // Words about the last Send: why it was refused, or briefly, that it went.
  readonly said = atom<{ text: string; trouble: boolean } | null>('comment said', null)

  // What is in the open box, as typed, so nothing typed is lost when the box has to close.
  typing = ''
  // Raw ephemeral strokes kept in memory per comment key until Send (never saved to storage).
  private readonly strokes_map = new Map<string, EphemeralStroke[]>()
  private preparing = false
  private readonly key: string
  private timer = 0
  private serial = 0
  private readonly stop: () => void

  constructor(
    private readonly session: string,
    private readonly storage: () => Store | null = () => window.localStorage,
  ) {
    this.key = `tldraw-sync.comments.${session}${page_generation ? `.${page_generation}` : ''}`
    this.read()

    // Another page of this board on this device writes the same comments.
    const heard = (event: StorageEvent) => {
      if (event.key === this.key) this.read()
    }
    window.addEventListener('storage', heard)
    this.stop = () => window.removeEventListener('storage', heard)
  }

  // What this device holds now, whichever page wrote it last. A send under way is this page's.
  private read(): void {
    if (this.sending) return

    try {
      const stored = drafts_parse(this.storage()?.getItem(this.key) ?? null)

      if (JSON.stringify(stored) !== JSON.stringify(this.drafts.get())) this.drafts.set(stored)
    } catch {
      // Without storage the comments last as long as the page.
    }
  }

  private keep(drafts: Drafts): void {
    this.drafts.set(drafts)

    try {
      this.storage()?.setItem(this.key, JSON.stringify(drafts))
    } catch {
      // Kept for this visit even when the device cannot save it.
    }
  }

  private say(text: string, trouble: boolean, for_ms: number | null): void {
    window.clearTimeout(this.timer)
    this.said.set({ text, trouble })

    if (for_ms !== null) this.timer = window.setTimeout(() => this.said.set(null), for_ms)
  }

  // On the board and in this view: a comment is shown, counted and sent for such shapes only.
  present(editor: Editor): (id: string) => boolean {
    return (id) => {
      const shape = editor.getShape(id as TLShapeId)
      return shape !== undefined && !editor.isShapeHidden(shape)
    }
  }

  live(editor: Editor): readonly Pinned[] {
    return comments_live(this.drafts.get(), this.present(editor))
  }

  get sending(): boolean {
    return this.drafts.get().sending !== null
  }

  key_new(): string {
    this.serial += 1
    return `${Date.now().toString(36)}-${this.serial}-${Math.floor(Math.random() * 1e9)}`
  }

  private strokes_prune(drafts: Drafts): void {
    const live_keys = new Set(drafts.comments.map((comment) => comment.key))

    for (const key of this.strokes_map.keys()) {
      if (!live_keys.has(key)) this.strokes_map.delete(key)
    }
  }

  strokes_add(key: string, strokes: readonly EphemeralStroke[]): void {
    const non_empty = strokes.filter((stroke) => stroke.points.length > 0)

    if (non_empty.length === 0) return

    const kept = [...(this.strokes_map.get(key) ?? []), ...non_empty].slice(-stroke_keep_max)
    this.strokes_map.set(key, kept)
    this.strokes_prune(this.drafts.get())
  }

  strokes_for(key: string): readonly EphemeralStroke[] {
    return this.strokes_map.get(key) ?? []
  }

  // Writes the comment in `open`; with no words, removes it. Returns why not, if not.
  write(
    editor: Editor,
    open: Open,
    text: string,
    strokes: readonly EphemeralStroke[] | undefined = open.strokes,
  ): string | null {
    this.read()

    if (this.sending) return 'These comments are being sent.'

    const result = comment_write(
      this.drafts.get(),
      open.key,
      open.ids,
      text,
      open.ordered === true,
    )

    if (!result.ok) return result.message

    const written = result.drafts.comments.find((comment) => comment.key === open.key)
    const shapes = written?.ids.filter(this.present(editor)) ?? []

    // The message it will go in must be able to hold it. One that cannot is not kept.
    if (written !== undefined && shapes.length > 0) {
      const live = comments_live(result.drafts, this.present(editor))

      if (!comments_fit(live)) return refusal_full

      try {
        selection_of(editor, this.session, shapes)
      } catch (error) {
        if (error instanceof SendError) return error.message

        throw error
      }
    }

    this.keep(result.drafts)

    if (written === undefined) this.strokes_map.delete(open.key)
    else if (strokes !== undefined && strokes.length > 0) this.strokes_add(open.key, strokes)

    this.said.set(null)
    return null
  }

  // What the chat holds of a send this device began: see `drafts_reconciled`.
  reconcile(pending: string | null, held: readonly string[] | null): void {
    const next = drafts_reconciled(this.drafts.get(), pending, held)

    if (next !== this.drafts.get()) {
      this.keep(next)
      this.strokes_prune(next)
    }
  }

  // Comments the board refused when they were sent again from the chat come back as they were.
  restore(comments: readonly ShapeComment[], message: string): void {
    const kept = this.drafts.get().comments
    const back = comments
      .filter((comment) => comment_index(kept, comment.ids) < 0)
      .map((comment) => ({ ...comment, key: this.key_new() }))
    this.keep({ comments: [...kept, ...back].slice(0, pinned_max), sending: null })
    this.say(message, true, null)
  }

  // Every comment in sight, as one message with the commented shapes as its selection.
  async send(editor: Editor): Promise<void> {
    this.read()
    const port = this.port.get()

    // An open box holds words that could not be kept: they are not dropped by a Send.
    if (
      port === null ||
      port.reason !== null ||
      this.sending ||
      this.preparing ||
      this.open.get() !== null
    ) {
      return
    }

    const comments = this.live(editor)

    if (comments.length === 0) return

    let selection: Selection

    try {
      selection = selection_of(editor, this.session, comments_ids(comments))
    } catch (error) {
      if (error instanceof SendError) return this.say(error.message, true, null)

      throw error
    }

    this.preparing = true
    let crop: CropDraft | undefined

    try {
      const items = comments.map((comment, index) => ({
        index,
        comment,
        strokes: this.strokes_for(comment.key),
      }))
      crop = await comment_ghost_crop(editor, this.session, items)
    } finally {
      this.preparing = false
    }

    if (this.sending || this.open.get() !== null) return

    this.said.set(null)
    const keys = comments.map((comment) => comment.key)
    const begun = (request: string) =>
      this.keep({ comments: this.drafts.get().comments, sending: { request, keys } })
    const outcome = await port.send(comments_text(comments), selection, begun, crop)

    if (outcome.kind === 'refused') {
      this.keep({ comments: this.drafts.get().comments, sending: null })
      return this.say(outcome.message, true, null)
    }

    assert(this.drafts.get().sending !== null, 'a request that flew was begun')
    const after = drafts_sent(this.drafts.get())
    this.keep(after)
    this.strokes_prune(after)

    if (outcome.kind === 'sent') this.say('Sent', false, flash_ms)
    else this.say('Not confirmed. Open the chat to send again.', true, waiting_ms)
  }

  dispose(): void {
    window.clearTimeout(this.timer)
    this.strokes_map.clear()
    this.stop()
  }
}
