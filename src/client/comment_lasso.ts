// Ephemeral comment lasso tool and controller: freezes shapes against dragging, draws fading
// green gesture trails without writing to the document, targets shapes with pure spatial
// geometry (`stroke_pick.ts`), and pipes voice-annotate phrases straight into `CommentStore`.

import {
  atom,
  StateNode,
  type Editor,
  type TLPointerEventInfo,
  type TLShapeId,
} from 'tldraw'
import { selection_count_max } from '../shared/chat_selection'
import { comment_text_clean } from '../shared/shape_comments'
import type { TakeView } from '../shared/take'
import type { CommentStore } from './comment_store'
import { contacts_listen } from './contacts'
import {
  stroke_append,
  stroke_keep_max,
  stroke_pick,
  type EphemeralStroke,
  type PickResult,
  type StrokePoint,
} from './stroke_pick'
import type { TalkTake } from './talk_take'

export const comment_lasso_tool = 'comment_lasso'

const trail_fade_ms = 1250
const trails_max = 8
const preview_interval_ms = 32

export type LassoTrail = {
  readonly id: number
  readonly points: readonly StrokePoint[]
}

export type LassoTarget = {
  readonly ids: readonly string[]
  readonly ordered: boolean
  readonly strokes: readonly EphemeralStroke[]
}

const controllers = new WeakMap<Editor, CommentLasso>()

export function comment_lasso_attach(editor: Editor, lasso: CommentLasso): () => void {
  controllers.set(editor, lasso)
  return () => {
    if (controllers.get(editor) === lasso) controllers.delete(editor)
  }
}

export function comment_lasso_of(editor: Editor): CommentLasso | undefined {
  return controllers.get(editor)
}

function same_id_set(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false

  const sa = [...a].sort()
  const sb = [...b].sort()
  return sa.every((id, index) => id === sb[index])
}

function target_merge(prev: LassoTarget, pick: PickResult, stroke: EphemeralStroke): LassoTarget {
  const merged = [...prev.ids]

  for (const id of pick.ids) {
    if (!merged.includes(id) && merged.length < selection_count_max) merged.push(id)
  }

  const ordered = (prev.ordered || pick.ordered) && merged.length >= 2
  const ids = ordered ? merged : [...merged].sort()
  const strokes = [...prev.strokes, stroke].slice(-stroke_keep_max)
  return { ids, ordered, strokes }
}

export class CommentLasso {
  readonly active = atom<readonly StrokePoint[]>('lasso active', [])
  readonly trails = atom<readonly LassoTrail[]>('lasso trails', [])
  readonly preview = atom<readonly string[]>('lasso preview', [])
  readonly pending_pick = atom<LassoTarget | null>('lasso pending pick', null)

  private trail_serial = 0
  private preview_at_ms = 0
  private readonly timers = new Set<number>()
  // Targets gathered before `take.now` gets its id while the microphone opens.
  private staged = new Map<number, LassoTarget>()
  // Targets per annotate take id, keyed by 1-based phrase number, kept until the take settles.
  private readonly runs = new Map<string, Map<number, LassoTarget>>()
  private readonly committed = new Set<string>()
  private take: TalkTake | null = null

  bind_take(take: TalkTake): void {
    this.take = take
  }

  private annotate_active(): boolean {
    const take = this.take
    return take !== null && take.mode.get() === 'annotate' && take.phase.get() !== 'idle'
  }

  toggle(editor: Editor): void {
    if (editor.getCurrentToolId() === comment_lasso_tool) {
      editor.setCurrentTool('select')
      return
    }

    const take = this.take

    if (take !== null && take.phase.get() !== 'idle') take.stop()

    this.staged = new Map()
    this.pending_pick.set(null)
    this.preview.set([])
    editor.run(() => editor.selectNone(), { history: 'ignore' })
    editor.setCurrentTool(comment_lasso_tool)

    if (take !== null && take.ability === 'ready' && take.startable('annotate')) {
      take.start(editor, 'annotate')
    }
  }

  on_exit(): void {
    this.stroke_cancel()
    this.pending_pick.set(null)

    if (this.annotate_active()) this.take?.stop()
  }

  stroke_begin(editor: Editor, point: StrokePoint): void {
    const points = [point]
    this.active.set(points)
    this.preview_at_ms = performance.now()
    this.preview.set(stroke_pick(editor, points).ids)
  }

  stroke_move(editor: Editor, point: StrokePoint): void {
    const current = this.active.get()

    if (current.length === 0) return

    const min_step = 2 / Math.max(editor.getZoomLevel(), 0.1)
    const next = stroke_append(current, point, min_step)

    if (next.length === current.length) return

    this.active.set(next)
    const now = performance.now()

    if (now - this.preview_at_ms >= preview_interval_ms) {
      this.preview_at_ms = now
      this.preview.set(stroke_pick(editor, next).ids)
    }
  }

  stroke_end(editor: Editor, point: StrokePoint): void {
    const current = this.active.get()
    this.active.set([])
    this.preview.set([])

    if (current.length === 0) return

    const min_step = 1 / Math.max(editor.getZoomLevel(), 0.1)
    const points = stroke_append(current, point, min_step)
    this.trail_add(points)
    const pick = stroke_pick(editor, points)

    if (this.annotate_active()) {
      this.voice_pick(points, pick)
      return
    }

    if (pick.ids.length === 0) {
      this.pending_pick.set(null)
      editor.run(() => editor.selectNone(), { history: 'ignore' })
      return
    }

    const target: LassoTarget = { ids: pick.ids, ordered: pick.ordered, strokes: [{ points }] }
    this.pending_pick.set(target)
    editor.run(() => editor.setSelectedShapes(pick.ids as TLShapeId[]), { history: 'ignore' })
  }

  stroke_cancel(): void {
    this.active.set([])
    this.preview.set([])
  }

  pending_for(ids: readonly string[]): LassoTarget | null {
    const pick = this.pending_pick.get()
    return pick !== null && same_id_set(pick.ids, ids) ? pick : null
  }

  private trail_add(points: readonly StrokePoint[]): void {
    const id = (this.trail_serial += 1)
    const next = [...this.trails.get(), { id, points }].slice(-trails_max)
    this.trails.set(next)
    const timer = window.setTimeout(() => {
      this.timers.delete(timer)
      this.trails.set(this.trails.get().filter((trail) => trail.id !== id))
    }, trail_fade_ms)
    this.timers.add(timer)
  }

  private voice_pick(points: readonly StrokePoint[], pick: PickResult): void {
    const take = this.take

    if (take === null) return

    if (pick.ids.length === 0) {
      // A short tap on empty paper clears the aimed target; a wide miss leaves it alone.
      if (points.length <= 4) {
        this.bucket_for(take.now.get()).delete(take.said.get().length + 1)
        take.aim([])
      }

      return
    }

    const n = take.said.get().length + 1
    const now_id = take.now.get()
    const bucket = this.bucket_for(now_id)
    const stroke: EphemeralStroke = { points }
    const prev = bucket.get(n)
    const target: LassoTarget =
      prev === undefined
        ? { ids: pick.ids, ordered: pick.ordered, strokes: [stroke] }
        : target_merge(prev, pick, stroke)
    bucket.set(n, target)
    take.aim(target.ids)
  }

  private bucket_for(take_id: string | null): Map<number, LassoTarget> {
    if (take_id === null) return this.staged

    let map = this.runs.get(take_id)

    if (map === undefined) {
      map = this.staged.size > 0 ? this.staged : new Map()
      this.staged = new Map()
      this.runs.set(take_id, map)
    }

    return map
  }

  // Binds staged pre-mic targets once the take receives its id, commits settled phrases into
  // `CommentStore`, and releases finished temporary annotate takes on the server.
  sync_voice(
    editor: Editor,
    take: TalkTake,
    comments: CommentStore,
    notice_show: (text: string) => void,
  ): void {
    const now_id = take.now.get()

    if (now_id !== null && take.mode.get() === 'annotate') this.bucket_for(now_id)

    const views = take.views.get()

    for (const [take_id, targets] of [...this.runs.entries()]) {
      const view = views[take_id]

      if (view === undefined) continue

      this.commit_view(editor, take, comments, take_id, view, targets, notice_show)
    }
  }

  private commit_view(
    editor: Editor,
    take: TalkTake,
    comments: CommentStore,
    take_id: string,
    view: TakeView,
    targets: Map<number, LassoTarget>,
    notice_show: (text: string) => void,
  ): void {
    for (const phrase of view.phrases) {
      const mark = `${take_id}:${phrase.n}`

      if (this.committed.has(mark) || phrase.state !== 'heard') continue

      this.committed.add(mark)
      const text = comment_text_clean(phrase.text ?? '')
      const target = targets.get(phrase.n)
      const ids = target?.ids ?? phrase.ids

      if (text !== '' && ids.length > 0) {
        const open = {
          key: comments.key_new(),
          ids,
          ordered: target?.ordered === true,
          strokes: target?.strokes,
        }
        const refused = comments.write(editor, open, text)

        if (refused !== null) notice_show(refused)
      }

      if (take.now.get() === take_id) take.annotate_hide(phrase.n)
    }

    const settled = view.phrases.every((p) => p.state !== 'open' && p.state !== 'closed')

    if (view.stopped && settled) {
      this.runs.delete(take_id)
      take.annotate_done(take_id)
    }
  }

  dispose(): void {
    for (const timer of this.timers) window.clearTimeout(timer)

    this.timers.clear()
    this.runs.clear()
    this.staged.clear()
    this.committed.clear()
  }
}

class LassoIdle extends StateNode {
  static override id = 'idle'

  override onPointerDown(info: TLPointerEventInfo): void {
    if (info.button !== 0 || this.editor.inputs.getIsPinching()) return

    this.parent.transition('stroking', info)
  }
}

class LassoStroking extends StateNode {
  static override id = 'stroking'
  private pointer_id: number | null = null
  private unlisten: (() => void) | null = null

  override onEnter(info: TLPointerEventInfo): void {
    this.pointer_id = info.pointerId
    this.release()
    this.unlisten = contacts_listen({
      ended: (ending) => {
        if (ending.contact.id === this.pointer_id && ending.reason !== 'up') {
          this.cancel()
        }
      },
    })
    this.editor.disposables.add(this.release)
    const pt = this.editor.inputs.currentPagePoint
    comment_lasso_of(this.editor)?.stroke_begin(this.editor, { x: pt.x, y: pt.y })
  }

  private release = (): void => {
    this.unlisten?.()
    this.unlisten = null
    this.editor.disposables.delete(this.release)
  }

  override onExit = (): void => {
    this.release()
    this.pointer_id = null
  }

  private cancel(): void {
    comment_lasso_of(this.editor)?.stroke_cancel()
    this.parent.transition('idle')
  }

  override onPointerDown(): void {
    this.cancel()
  }

  override onPointerMove(info: TLPointerEventInfo): void {
    if (info.pointerId !== this.pointer_id) return

    if (this.editor.inputs.getIsPinching()) return this.cancel()

    const pt = this.editor.inputs.currentPagePoint
    comment_lasso_of(this.editor)?.stroke_move(this.editor, { x: pt.x, y: pt.y })
  }

  override onPointerUp(info: TLPointerEventInfo): void {
    if (info.pointerId !== this.pointer_id) return

    const pt = this.editor.inputs.currentPagePoint
    comment_lasso_of(this.editor)?.stroke_end(this.editor, { x: pt.x, y: pt.y })
    this.parent.transition('idle')
  }

  override onCancel = () => this.cancel()
  override onInterrupt = () => this.cancel()
  override onComplete = () => this.cancel()
}

export class CommentLassoTool extends StateNode {
  static override id = comment_lasso_tool
  static override initial = 'idle'

  static override children() {
    return [LassoIdle, LassoStroking]
  }

  override onEnter(): void {
    this.editor.setCursor({ type: 'cross', rotation: 0 })
  }

  override onExit(): void {
    this.editor.setCursor({ type: 'default', rotation: 0 })
    comment_lasso_of(this.editor)?.on_exit()
  }

  override onKeyDown(info: { key: string }): void {
    if (info.key === 'Escape') this.editor.setCurrentTool('select')
  }
}
