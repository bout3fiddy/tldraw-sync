// A picture on the board itself: a design an agent puts there, a screenshot the person adds.
// The board keeps the file and the canvas names it, so both screens show it, the drawing an
// agent fetches shows it, and nothing from anywhere else can be put beside it.

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { screen_quarters } from './picture_file'
import { board_menu } from './one_canvas'
import { board_linked, stroke } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// How many pictures a screen is showing, loaded.
const shown = (page: Page) =>
  page
    .locator('.tl-shape[data-shape-type="image"] img')
    .evaluateAll((images) => images.filter((i) => (i as HTMLImageElement).naturalWidth > 0).length)

// The kinds of shape the board itself holds, whatever a page believes.
async function held(origin: string, session: string): Promise<string[]> {
  const shapes = await (await fetch(`${origin}/api/drawing.json?session=${session}`)).json()
  return (shapes as { type: string }[]).map((shape) => shape.type).sort()
}

// Whether the drawing an agent fetches shows the red and the blue of the pictures.
async function colours(page: Page, origin: string, session: string) {
  const png = Buffer.from(
    await (await fetch(`${origin}/api/drawing.png?session=${session}`)).arrayBuffer(),
  )
  return page.evaluate(async (base64) => {
    const image = new Image()
    image.src = `data:image/png;base64,${base64}`
    await image.decode().catch(() => undefined)

    if (image.width === 0) return 'no drawing'

    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    const { data } = context.getImageData(0, 0, image.width, image.height)
    let red = 0
    let blue = 0

    for (let at = 0; at < data.length; at += 4) {
      if (data[at]! > 180 && data[at + 2]! < 90) red += 1
      else if (data[at + 2]! > 160 && data[at]! < 90) blue += 1
    }

    return red > 1000 && blue > 1000 ? 'red and blue' : `red ${red}, blue ${blue}`
  }, png.toString('base64'))
}

test('an agent places a picture, a person adds one, and nothing from elsewhere gets on', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, bound, root, session, origin }) => {
    // The agent gives the board a design and places it with one edit.
    const design = path.join(root, 'design.png')
    fs.writeFileSync(design, screen_quarters(600, 400))
    const kept = bound('picture', '--file', design)
    expect(kept).toMatchObject({ code: 'picture_kept', width: 600, height: 400 })
    expect(bound('picture', '--file', design).hash).toBe(kept.hash)
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const edit = path.join(root, 'place.json')
    const adds = [{ ...kept.shape, x: 100, y: 100 }]
    fs.writeFileSync(
      edit,
      JSON.stringify({ base_sequence: scene.base_sequence, adds, updates: [], deletes: [] }),
    )
    expect(bound('edit', '--file', edit).code).toBe('edit_written')

    for (const page of [ipad, stage]) await expect.poll(() => shown(page)).toBe(1)

    // The person adds a screenshot from the pad's menu. It is drawn again as pixels and kept.
    const chooser = ipad.waitForEvent('filechooser')
    await board_menu(ipad, 'Add picture')
    const screenshot = { name: 'IMG_0042.PNG', mimeType: 'image/png' }
    await (await chooser).setFiles({ ...screenshot, buffer: screen_quarters(2360, 1640) })

    for (const page of [ipad, stage]) await expect.poll(() => shown(page)).toBe(2)

    // A pasted or dropped file takes the same way; what is not a picture is said so.
    const editor = await canvas_editor(ipad)
    await editor.evaluate(async (editor, base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const picture = new File([bytes], 'pasted.png', { type: 'image/png' })
      const words = new File(['not a picture'], 'notes.pdf', { type: 'application/pdf' })
      await editor.putExternalContent({ type: 'files', files: [picture, words] })
    }, screen_quarters(320, 200).toString('base64'))
    await expect(ipad.getByText('Only pictures can go on the board.')).toBeVisible()

    for (const page of [ipad, stage]) await expect.poll(() => shown(page)).toBe(3)

    // A real paste on the page reaches the canvas, though tldraw's own interface is hidden.
    const pasted = (selector: string) =>
      ipad.evaluate(
        ([selector, base64]) => {
          const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
          const transfer = new DataTransfer()
          transfer.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
          const init = { clipboardData: transfer, bubbles: true, cancelable: true }
          const target = document.querySelector(selector)
          return target !== null && !target.dispatchEvent(new ClipboardEvent('paste', init))
        },
        [selector, screen_quarters(320, 200).toString('base64')] as const,
      )
    expect(await pasted('body')).toBe(true)

    for (const page of [ipad, stage]) await expect.poll(() => shown(page)).toBe(4)

    // By touch there is no paste on a canvas: the menu lets down a field that takes one. What
    // is not a picture is said so, and the field stays for another try.
    await board_menu(ipad, 'Paste picture')
    const box = ipad.getByRole('textbox', { name: 'Press and hold here, then Paste' })
    await expect(box).toBeFocused()
    await box.evaluate((field) => {
      const transfer = new DataTransfer()
      transfer.setData('text/plain', 'words')
      const init = { clipboardData: transfer, bubbles: true, cancelable: true }
      field.dispatchEvent(new ClipboardEvent('paste', init))
    })
    await expect(ipad.getByText('There is no picture to paste. Copy one first.')).toBeVisible()
    await expect(box).toHaveText('')
    expect(await pasted('.paste__field')).toBe(true)
    await expect(box).toHaveCount(0)

    for (const page of [ipad, stage]) await expect.poll(() => shown(page)).toBe(5)

    const five = ['image', 'image', 'image', 'image', 'image']
    expect(await held(origin, session)).toEqual(five)
    await expect.poll(() => colours(stage, origin, session)).toBe('red and blue')
    await ipad.screenshot({ path: test.info().outputPath('pad.png') })
    await stage.screenshot({ path: test.info().outputPath('stage.png') })

    // The eraser rubbing out what was drawn on a picture leaves the picture. Rubbed on its
    // own, the picture is erased.
    const rub = (alone: boolean) =>
      editor.evaluate((editor, alone) => {
        const picture = editor.getCurrentPageShapes().find((shape) => shape.type === 'image')!
        const drawn = editor.createShape({ type: 'geo' }).getCurrentPageShapes().at(-1)!
        const rubbed = alone ? [picture.id] : [picture.id, drawn.id]
        editor.setCurrentTool('eraser')
        editor.setErasingShapes(rubbed)
        editor.deleteShapes(rubbed)
        editor.setErasingShapes([])
        editor.setCurrentTool('draw')
        editor.deleteShapes([drawn.id])
        return editor.getCurrentPageShapes().map((shape) => shape.type)
      }, alone)
    expect(await rub(false)).toEqual(five)
    five.pop()
    expect(await rub(true)).toEqual(five)

    // And by hand: the eraser pressed where pictures lie, with no ink among them, takes them,
    // as it takes every line it crosses.
    const spot = await editor.evaluate((editor) => {
      const picture = editor.getCurrentPageShapes().findLast((shape) => shape.type === 'image')!
      editor.bringToFront([picture.id])
      editor.setCurrentTool('eraser')
      const centre = editor.pageToViewport(editor.getShapePageBounds(picture)!.center)
      const frame = editor.getContainer().getBoundingClientRect()
      return { x: frame.left + centre.x, y: frame.top + centre.y }
    })
    await stroke(ipad, spot, { x: 6, y: 6 })
    five.length = 0
    await expect
      .poll(() => editor.evaluate((editor) => editor.getCurrentPageShapes().map((s) => s.type)))
      .toEqual(five)
    await editor.evaluate((editor) => editor.setCurrentTool('draw'))
    await expect.poll(() => held(origin, session)).toEqual(five)

    // A page that offers an image from elsewhere, or an embedded page, has them left out:
    // the board never holds them, and the page comes to agree.
    await editor.evaluate((editor) => {
      const props = { name: 'x', src: 'https://example.com/x.png', w: 10, h: 10 }
      const outside = { ...props, mimeType: 'image/png', isAnimated: false }
      const id = 'asset:outside' as Parameters<typeof editor.getAsset>[0]
      editor.createAssets([{ id, typeName: 'asset', type: 'image', props: outside, meta: {} }])
      editor.createShape({ type: 'image', props: { assetId: id, w: 10, h: 10 } })
      editor.createShape({ type: 'embed', props: { url: 'https://example.com', w: 90, h: 90 } })
    })
    await expect
      .poll(() => editor.evaluate((editor) => editor.getCurrentPageShapes().length))
      .toBe(0)
    await expect
      .poll(() => editor.evaluate((editor) => editor.getAssets().map((asset) => asset.id)))
      .not.toContain('asset:outside')
    expect(await held(origin, session)).toEqual(five)
  })
})
