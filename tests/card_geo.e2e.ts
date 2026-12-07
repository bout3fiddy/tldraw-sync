// A card on the board: an agent asks for one by name, and both screens and the drawing an agent
// fetches draw it with the board's round corners and its words inside.

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { board_linked } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// The outline a screen draws for the card: a path whose corners are curves.
const outline = (page: Page) =>
  page
    .locator('.tl-shape[data-shape-type="geo"] svg path')
    .first()
    .getAttribute('d', { timeout: 10_000 })

test('an agent adds a card and both screens draw its round corners', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, bound, root, session, origin }) => {
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const card = {
      typeName: 'shape',
      id: 'shape:new-card',
      type: 'geo',
      parentId: 'page:page',
      index: 'a1',
      x: 120,
      y: 120,
      rotation: 0,
      isLocked: false,
      opacity: 1,
      meta: {},
      props: {
        geo: 'card',
        w: 320,
        h: 180,
        growY: 0,
        dash: 'solid',
        fill: 'semi',
        color: 'green',
        labelColor: 'black',
        size: 'm',
        font: 'sans',
        align: 'middle',
        verticalAlign: 'middle',
        text: 'A card',
        url: '',
        scale: 1,
        flipX: false,
        flipY: false,
      },
    }
    const edit = path.join(root, 'card.json')
    const adds = [card]
    fs.writeFileSync(
      edit,
      JSON.stringify({ base_sequence: scene.base_sequence, adds, updates: [], deletes: [] }),
    )
    expect(bound('edit', '--file', edit).code).toBe('edit_written')

    for (const page of [ipad, stage]) {
      await expect.poll(() => outline(page)).toContain('C')
      await expect(page.locator('.tl-shape[data-shape-type="geo"]')).toContainText('A card')
    }

    const png = await fetch(`${origin}/api/drawing.png?session=${session}`)
    expect(png.status).toBe(200)

    if (process.env.CARD_SHOT) {
      fs.writeFileSync(process.env.CARD_SHOT, Buffer.from(await png.arrayBuffer()))
      await ipad.screenshot({ path: `${process.env.CARD_SHOT}.ipad.png` })
    }
  })
})
