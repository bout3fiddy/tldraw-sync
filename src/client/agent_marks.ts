// What the agent has marked on the canvas, read from the chat this page already holds: the
// comments its newest answer pinned to shapes, and the shapes it says it is working on
// (`shared/agent_marks.ts`). A comment stays until the reader resolves it on this device, or
// the agent pins new ones.

import { atom } from 'tldraw'
import { assert } from '../shared/assert'
import { answer_pinned, status_focus, type Focus } from '../shared/agent_marks'
import type { AgentMessage, ChatItem } from '../shared/board_chat'
import { comments_max } from '../shared/shape_comments'
import { event_state_terminal } from '../shared/whiteboard'
import { thread_working } from './chat_thread'

export type Note = {
  readonly key: string
  readonly n: number
  readonly ids: readonly string[]
  readonly text: string
}

export type Marks = {
  // The answer the notes came with, by its place among the board's answers. Zero for none.
  readonly seq: number
  readonly notes: readonly Note[]
  readonly focus: Focus | null
}

export const marks_none: Marks = { seq: 0, notes: [], focus: null }

type Said = { readonly seq: number; readonly text: string }

// The newest words the agent has said that pin comments, wherever it said them.
function said_newest(items: readonly ChatItem[], messages: readonly AgentMessage[]): Said | null {
  const said: Said[] = messages.map((message) => ({ seq: message.answer_seq, text: message.text }))

  for (const item of items) {
    const ended = event_state_terminal(item.state) && item.reply !== null

    if (ended && item.answer_seq !== null) said.push({ seq: item.answer_seq, text: item.reply! })
  }

  const pinning = said.filter((answer) => answer_pinned(answer.text) !== null)
  assert(pinning.length <= said.length, 'only what was said can pin')
  return pinning.reduce<Said | null>((a, b) => (a === null || b.seq > a.seq ? b : a), null)
}

export function marks_read(
  items: readonly ChatItem[],
  messages: readonly AgentMessage[],
  resolved: readonly number[],
): Marks {
  const newest = said_newest(items, messages)
  const comments = newest === null ? [] : answer_pinned(newest.text)!.comments
  const working = thread_working(items)
  const focus = working?.status ? status_focus(working.status) : null
  const notes = comments
    .map((comment, index) => ({ ...comment, n: index + 1, key: `${newest!.seq}:${index + 1}` }))
    .filter((note) => !resolved.includes(note.n))
  assert(notes.length <= comments_max, 'one answer pins a bounded number of comments')
  return {
    seq: newest?.seq ?? 0,
    notes,
    focus: focus !== null && focus.ids.length > 0 ? focus : null,
  }
}

type Store = Pick<Storage, 'getItem' | 'setItem'>
type Kept = { seq: number; resolved: number[] }

const kept_none: Kept = { seq: 0, resolved: [] }

// What this device stored, or nothing for anything else.
export function kept_parse(raw: string | null): Kept {
  assert(raw === null || typeof raw === 'string', 'storage holds text')

  try {
    const kept = JSON.parse(raw ?? 'null') as Partial<Kept> | null
    const numbers = Array.isArray(kept?.resolved) ? kept.resolved : null
    const valid =
      numbers !== null &&
      Number.isSafeInteger(kept?.seq) &&
      numbers.length <= comments_max &&
      numbers.every((n) => Number.isInteger(n) && n >= 1 && n <= comments_max)
    return valid ? { seq: kept!.seq!, resolved: numbers } : kept_none
  } catch {
    return kept_none
  }
}

export class AgentMarks {
  readonly marks = atom<Marks>('agent marks', marks_none)
  readonly open = atom<string | null>('agent note open', null)
  private readonly key: string
  private kept: Kept
  private items: readonly ChatItem[] = []
  private messages: readonly AgentMessage[] = []

  constructor(
    session: string,
    private readonly storage: () => Store | null = () => window.localStorage,
  ) {
    assert(session.length > 0, 'marks belong to a board')
    this.key = `tldraw-sync.agent-notes.${session}`
    this.kept = kept_parse(this.stored())
  }

  private stored(): string | null {
    try {
      return this.storage()?.getItem(this.key) ?? null
    } catch {
      return null
    }
  }

  // The chat as this page now holds it.
  read(items: readonly ChatItem[] | null, messages: readonly AgentMessage[] = []): void {
    this.items = items ?? []
    this.messages = messages
    const fresh = marks_read(this.items, messages, [])

    // Comments pinned since are new: what was resolved was resolved of the ones before.
    if (fresh.seq !== this.kept.seq && fresh.seq > 0) this.kept = { seq: fresh.seq, resolved: [] }

    const marks = marks_read(this.items, messages, this.kept.resolved)
    assert(marks.seq === fresh.seq, 'resolving changes no answer')

    if (JSON.stringify(marks) !== JSON.stringify(this.marks.get())) this.marks.set(marks)

    if (!marks.notes.some((note) => note.key === this.open.get())) this.open.set(null)
  }

  // Read and done with, on this device.
  resolve(note: Note): void {
    assert(note.n >= 1 && note.n <= comments_max, 'a note has its number')
    this.kept = { seq: this.marks.get().seq, resolved: [...this.kept.resolved, note.n] }

    try {
      this.storage()?.setItem(this.key, JSON.stringify(this.kept))
    } catch {
      // A device that cannot store shows the note again after a reload.
    }

    this.read(this.items, this.messages)
  }
}
