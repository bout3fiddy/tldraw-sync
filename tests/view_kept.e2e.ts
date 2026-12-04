// A reload opens the board where the person was on it, and a board first opened on a device
// shows its drawing, however far from the paper's corner that was made.

import { expect, test } from '@playwright/test'
import { canvas_editor } from './canvas_editor'
import { board_linked } from './whiteboard_board'

test.use({ trace: 'off' })

test('the pad opens a board on its drawing, then where the person last was', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, origin, session }) => {
    // A drawing made far from the corner the paper begins at.
    const far = { x: 5000, y: 9000, w: 400, h: 300 }
    await (
      await canvas_editor(ipad)
    ).evaluate((editor, far) => {
      editor.createShape({ type: 'geo', x: far.x, y: far.y, props: { w: far.w, h: far.h } })
    }, far)
    // The page is asked again while it is still mounting its canvas after a reload.
    const camera = async () => {
      try {
        const editor = await canvas_editor(ipad)
        return await editor.evaluate((editor) => {
          const { x, y, z } = editor.getCamera()
          const view = editor.getViewportPageBounds()
          return { x, y, z, view: { x: view.x, y: view.y, maxX: view.maxX, maxY: view.maxY } }
        })
      } catch {
        return { x: 0, y: 0, z: 0, view: { x: 0, y: 0, maxX: 0, maxY: 0 } }
      }
    }
    const sees = (view: { x: number; y: number; maxX: number; maxY: number }) =>
      view.x <= far.x && view.y <= far.y && view.maxX >= far.x + far.w && view.maxY >= far.y + far.h

    // Nothing is kept for a view nobody chose: this device opens the board on the drawing.
    expect(sees((await camera()).view)).toBe(false)
    const held = async () => {
      const shapes = await (await fetch(`${origin}/api/drawing.json?session=${session}`)).json()
      return (shapes as unknown[]).length
    }
    await expect.poll(held).toBe(1)
    await ipad.reload()
    await expect.poll(async () => sees((await camera()).view)).toBe(true)

    // The person moves; a reload opens there, not on the whole drawing again.
    const chosen = { x: -4800, y: -8950, z: 2 }
    await (
      await canvas_editor(ipad)
    ).evaluate((editor, chosen) => {
      // The editor itself is not an answer a test can carry back.
      editor.setCamera(chosen, { immediate: true })
    }, chosen)
    const stored = () =>
      ipad.evaluate(() => {
        const key = Object.keys(localStorage).filter((k) => /\.camera\./.test(k))
        return key.length === 1 ? localStorage.getItem(key[0]!) : `${key.length} kept`
      })
    await expect.poll(stored).toBe(JSON.stringify(chosen))
    await ipad.reload()
    await expect.poll(async () => (await camera()).z).toBe(2)
    expect(await camera()).toMatchObject(chosen)

    // What is kept that is no camera is passed over, and the drawing is shown.
    await ipad.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => /\.camera\./.test(k))!
      localStorage.setItem(key, '{"x":"<img>","y":0,"z":1}')
    })
    await ipad.reload()
    await expect.poll(async () => sees((await camera()).view)).toBe(true)
  })
})
