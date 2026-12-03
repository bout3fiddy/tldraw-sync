// A picture on the board itself: a design an agent puts there, a screenshot the person adds.
// The board keeps the file and the canvas names it, so both screens show it, the drawing an
// agent fetches shows it, and nothing from anywhere else can be put beside it.

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { screen_quarters } from './picture_file'
import { board_menu } from './one_canvas'
import { board_linked } from './whiteboard_board'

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

    expect(await held(origin, session)).toEqual(['image', 'image', 'image'])
    await expect.poll(() => colours(stage, origin, session)).toBe('red and blue')
    await ipad.screenshot({ path: test.info().outputPath('pad.png') })
    await stage.screenshot({ path: test.info().outputPath('stage.png') })

    // The eraser passes over a picture and leaves it: only what was drawn on it is rubbed out.
    const left = await editor.evaluate((editor) => {
      const [picture] = editor.getCurrentPageShapes()
      editor.setCurrentTool('eraser')
      editor.deleteShapes([picture!.id])
      editor.setCurrentTool('draw')
      return editor.getCurrentPageShapes().length
    })
    expect(left).toBe(3)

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
      .toBe(3)
    await expect
      .poll(() => editor.evaluate((editor) => editor.getAssets().map((asset) => asset.id)))
      .not.toContain('asset:outside')
    expect(await held(origin, session)).toEqual(['image', 'image', 'image'])
  })
})
