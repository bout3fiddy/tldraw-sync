// Visual overlay and voice bridge for the ephemeral comment lasso: renders the live green
// stroke, fading lifted trails, and evergreen outline glow over matched shapes, and commits
// settled annotate phrases straight into `CommentStore`.

import './comment_lasso.css'
import { useEffect } from 'react'
import { useEditor, useValue, type Editor } from 'tldraw'
import { comment_lasso_attach, type CommentLasso } from './comment_lasso'
import type { CommentStore } from './comment_store'
import type { StrokePoint } from './stroke_pick'
import { outline_path, outlines_of } from './talk_shapes'
import type { TalkTake } from './talk_take'

function points_path(editor: Editor, points: readonly StrokePoint[]): string {
  const steps = points.map((point, index) => {
    const screen = editor.pageToViewport(point)
    return `${index === 0 ? 'M' : 'L'}${screen.x.toFixed(1)} ${screen.y.toFixed(1)}`
  })

  if (steps.length === 1) steps.push(steps[0]!.replace('M', 'L'))

  return steps.join('')
}

function layer_read(editor: Editor, lasso: CommentLasso) {
  const active = lasso.active.get()
  const trails = lasso.trails.get()
  const preview = lasso.preview.get()

  if (active.length === 0 && trails.length === 0 && preview.length === 0) return null

  const zoom = editor.getZoomLevel()
  return {
    active_d: active.length > 0 ? points_path(editor, active) : '',
    trails: trails.map((trail) => ({ id: trail.id, d: points_path(editor, trail.points) })),
    outlines: outlines_of(editor, preview).map((outline) => ({
      d: outline_path(outline, (point) => editor.pageToViewport(point)),
      width: outline.width * zoom + 1.5,
    })),
  }
}

type LayerProps = {
  lasso: CommentLasso
  comments: CommentStore
  take: TalkTake
  notice_show: (text: string) => void
}

export function CommentLassoLayer({ lasso, comments, take, notice_show }: LayerProps) {
  const editor = useEditor()
  useEffect(() => {
    lasso.bind_take(take)
    return comment_lasso_attach(editor, lasso)
  }, [editor, lasso, take])

  const now_id = useValue('lasso take now', () => take.now.get(), [take])
  const views = useValue('lasso take views', () => take.views.get(), [take])
  useEffect(() => {
    lasso.sync_voice(editor, take, comments, notice_show)
  }, [editor, lasso, take, comments, notice_show, now_id, views])

  const shown = useValue('lasso overlay', () => layer_read(editor, lasso), [editor, lasso])

  if (shown === null) return null

  return (
    <svg className="lasso-layer" aria-hidden="true">
      {shown.outlines.map((outline, index) => (
        <path
          key={index}
          className="lasso-layer__outline"
          d={outline.d}
          strokeWidth={outline.width}
        />
      ))}
      {shown.trails.map((trail) => (
        <path key={trail.id} className="lasso-layer__trail" d={trail.d} />
      ))}
      {shown.active_d !== '' && <path className="lasso-layer__active" d={shown.active_d} />}
    </svg>
  )
}
