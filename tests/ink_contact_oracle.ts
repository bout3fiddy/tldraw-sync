import { expect, type Page } from '@playwright/test'
import type { TLDrawShape, TLShape, TLShapeId } from 'tldraw'
import { force, mounted_editor, position, top } from './ink_contact_probe'
import { light_at, type Pixels } from './screen_pixels'

// Ignore pre-existing grid dots. A missing contact or a displaced corner must fail, not
// silently count as the outer radius. Positions are in CSS pixels, including pixel centers.
export function ink_errors(before: Pixels, after: Pixels) {
  return [0, 8, 16, 24, 32].map((i) => {
    const { x, y } = position(i)
    let best = Infinity

    for (let dy = -20; dy <= 20; dy++) {
      for (let dx = -20; dx <= 20; dx++) {
        const px = x + dx
        const py = top(0) + y + dy

        if (light_at(before, px, py) - light_at(after, px, py) > 64) {
          best = Math.min(best, Math.hypot(dx + 0.5, dy + 0.5))
        }
      }
    }

    expect(best).toBeLessThan(20)
    return Math.round(best * 10) / 10
  })
}

export async function read_scene(scene: string): Promise<TLShape[]> {
  const res = await fetch(scene, { signal: AbortSignal.timeout(5000) })
  expect(res.ok).toBe(true)
  return res.json()
}

export async function check_scene(
  scene: string,
  fixtures: TLShape[],
  moves: number[],
  tabs: boolean,
) {
  await expect
    .poll(async () => {
      const shapes = await read_scene(scene)
      const drawn = shapes.filter((s): s is TLDrawShape => s.type === 'draw' && s.props.isComplete)

      if (drawn.length !== moves.length) return false

      expect(shapes.filter((s) => s.type !== 'draw')).toEqual(fixtures)

      for (const [n, count] of moves.entries()) {
        const s = drawn.find((s) => s.y === top(n))!
        expect(s.x).toBe(position(0).x)
        expect(s.props.isPen).toBe(true)
        expect(s.props.segments.map(({ type }) => type)).toEqual(['free'])
        expect(s.props.segments[0]!.points).toEqual(
          Array.from({ length: count + 1 }, (_, i) => ({
            x: position(i).x - s.x,
            y: position(i).y,
            z: force(i) * 1.25,
          })),
        )
        const mark = s.meta.view as { visible_when?: unknown } | undefined
        expect(mark?.visible_when).toEqual(
          tabs ? [{ control: 'topic', values: ['t1'] }] : undefined,
        )
      }

      return true
    })
    .toBe(true)
}

// The native methods on the same mounted editor are the oracle for index allocation, ancestor
// opacity, binding visibility, erasure and viewport culling. Only run after the timed strokes.
export async function compare_layout(page: Page) {
  const handle = await mounted_editor(page)

  try {
    const results = await handle.evaluate((editor) => {
      const original = Object.getPrototypeOf(editor) as typeof editor
      const same = () => {
        const expected = original.getRenderingShapes.call(editor)
        const actual = editor.getRenderingShapes()
        const culled = editor.getNotVisibleShapes()
        const native = original.getNotVisibleShapes.call(editor)
        return (
          expected.length === actual.length &&
          expected.every((e, i) => {
            const a = actual[i]!
            return (
              a.shape === e.shape &&
              a.util === e.util &&
              a.index === e.index &&
              a.backgroundIndex === e.backgroundIndex &&
              a.opacity === e.opacity &&
              a.id === e.id
            )
          }) &&
          native.size === culled.size &&
          [...native].every((id) => culled.has(id))
        )
      }
      const ids = ['shape:scene-t1-0', 'shape:scene-t1-1'] as TLShapeId[]
      const first = ids[0]!
      const results = [same()]
      editor.setErasingShapes([first])
      results.push(same())
      editor.setErasingShapes([])
      editor.setCamera({ x: -2000, y: 0, z: 1 }, { immediate: true })
      results.push(same())
      editor.setCurrentTool('select')
      const group = 'shape:probe-group' as TLShapeId
      editor.groupShapes(ids, { groupId: group })

      if (editor.getShape(first)?.parentId !== group) throw Error('Expected grouped cards')

      const frame = 'shape:probe-frame' as TLShapeId
      editor.createShape({ id: frame, type: 'frame', opacity: 0.5 })
      editor.reparentShapes([group], frame)
      editor.setErasingShapes([frame, first])
      results.push(same())
      const hidden = editor.getShape('shape:scene-t0-0' as TLShapeId)!.meta
      editor.updateShape({ id: frame, type: 'frame', meta: hidden })
      results.push(same() && !editor.getRenderingShapes().some((s) => s.id === first))
      editor.updateShape({ id: frame, type: 'frame', meta: { view: null } })
      editor.reparentShapes(ids, editor.getCurrentPageId())
      results.push(same())
      editor.deleteShape(frame)
      results.push(same())
      return results
    })
    expect(results).toEqual([true, true, true, true, true, true, true])
  } finally {
    await handle.dispose()
  }
}
