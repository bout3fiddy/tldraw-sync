// The eraser takes ink first. A scribble over a block of code, a picture and a program is rubbed
// out and they stay, never marked to go while the rub crosses them. A rub that catches no ink
// takes what it touched, as ever.

import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import type { Editor } from 'tldraw'
import { canvas_editor } from './canvas_editor'
import { screen_quarters } from './picture_file'
import { board_linked, stroke } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// The kinds of shape the board itself holds, whatever a page believes.
async function held(origin: string, session: string): Promise<string[]> {
  const shapes = await (await fetch(`${origin}/api/drawing.json?session=${session}`)).json()
  return (shapes as { type: string }[]).map((shape) => shape.type).sort()
}

const kinds = (editor: Editor) => editor.getCurrentPageShapes().map((shape) => shape.type).sort()

test('the eraser rubs out a scribble and leaves the block, picture and program under it', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, root, session, origin }) => {
    const file = path.join(root, 'tally.ts')
    fs.writeFileSync(file, 'export const one = 1\nexport const two = 2\n')
    expect(bound('show', '--file', file, '--lines', '1-2').code).toBe('block_shown')
    const editor = await canvas_editor(ipad)
    await expect.poll(() => editor.evaluate(kinds)).toEqual(['text'])

    // A picture the person adds and a program, in a row beside the block.
    await editor.evaluate(async (editor, base64) => {
      const block = editor.getShapePageBounds(editor.getCurrentPageShapes()[0]!)!
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const files = [new File([bytes], 'shot.png', { type: 'image/png' })]
      const point = { x: block.maxX + 260, y: block.midY }
      await editor.putExternalContent({ type: 'files', files, point })
      const card = { x: block.maxX + 500, y: block.midY - 60, props: { w: 200, h: 120 } }
      const words = { x: block.maxX + 520, y: block.midY + 70, props: { w: 160 } }
      editor.createShapes([
        { type: 'geo', ...card },
        { type: 'text', ...words },
      ])
      const made = editor.getCurrentPageShapes().slice(-2)
      editor.groupShapes(made.map((shape) => shape.id))
      editor.selectNone()
    }, screen_quarters(320, 200).toString('base64'))
    const things = ['geo', 'group', 'image', 'text', 'text']
    await expect.poll(() => editor.evaluate(kinds)).toEqual(things)

    // One line across the row, from bare paper on the left to bare paper on the right, clear of
    // the tool strip at the edge of the screen.
    const row = await editor.evaluate((editor) => {
      const all = editor.getCurrentPageBounds()!
      editor.zoomToBounds(all, { inset: 400, animation: { duration: 0 } })
      const block = editor.getShapePageBounds(editor.getCurrentPageShapes()[0]!)!
      const frame = editor.getContainer().getBoundingClientRect()
      const screen = (x: number) => {
        const at = editor.pageToViewport({ x, y: block.midY })
        return { x: frame.left + at.x, y: frame.top + at.y }
      }
      return { from: screen(all.minX - 30), to: screen(all.maxX + 30), block_x: block.minX }
    })
    const by = { x: (row.to.x - row.from.x) / 3, y: 0 }
    await stroke(ipad, row.from, by)
    await expect.poll(() => editor.evaluate(kinds)).toEqual(['draw', ...things])

    // While the rub crosses the block, only the scribble is marked to go.
    await editor.evaluate((editor) => void editor.setCurrentTool('eraser'))
    let marked: string[] = []
    await stroke(ipad, row.from, by, async () => {
      const crossed = () => editor.evaluate((editor) => editor.inputs.getCurrentPagePoint().x)
      await expect.poll(crossed).toBeGreaterThan(row.block_x)
      marked = await editor.evaluate((editor) =>
        editor.getErasingShapeIds().map((id) => editor.getShape(id)!.type),
      )
    })
    expect(marked).toEqual(['draw'])
    await expect.poll(() => editor.evaluate(kinds)).toEqual(things)
    await expect.poll(() => held(origin, session)).toEqual(things)

    // A rub over the picture alone, with no ink in it, takes the picture.
    const down = await editor.evaluate((editor) => {
      const picture = editor.getCurrentPageShapes().find((shape) => shape.type === 'image')!
      const bounds = editor.getShapePageBounds(picture)!
      const frame = editor.getContainer().getBoundingClientRect()
      const top = editor.pageToViewport({ x: bounds.midX, y: bounds.minY - 20 })
      const bottom = editor.pageToViewport({ x: bounds.midX, y: bounds.maxY + 20 })
      return { x: frame.left + top.x, y: frame.top + top.y, by: (bottom.y - top.y) / 3 }
    })
    await stroke(ipad, down, { x: 0, y: down.by })
    const left = things.filter((kind) => kind !== 'image')
    await expect.poll(() => editor.evaluate(kinds)).toEqual(left)
    await expect.poll(() => held(origin, session)).toEqual(left)
  })
})
