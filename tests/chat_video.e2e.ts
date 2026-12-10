// A video chosen from the iPad's library: sent to the Mac as soon as it is chosen, named by the
// message it goes with, and saved whole by the agent that message reaches, which answers in
// text. The board never plays it. The video is made here with ffmpeg, as a WebM in a codec
// these browsers play, so the tile can show a frame of it and its length.

import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  answers,
  board_linked,
  chat_open,
  field,
  mine,
  read_event,
  send_ready,
} from './whiteboard_board'

test.use({ trace: 'off' })

const ffmpeg = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg'

// Two seconds of test pattern. VP8 where this ffmpeg has it, AV1 otherwise: WebM either way.
function film_made(root: string): string {
  const encoders = execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' })
  const codec = encoders.includes(' libvpx ') ? ['libvpx'] : ['libsvtav1', '-preset', '10']
  const out = path.join(root, 'hinge.webm')
  const source = ['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15', '-t', '2']
  const args = ['-v', 'error', ...source, '-c:v', ...codec, '-b:v', '200k', out]
  execFileSync(ffmpeg, args, { stdio: 'pipe' })
  return out
}

// Holds each video sent until let go, so the tile is seen on its way; or refuses it.
async function videos_held(page: Page) {
  let release = () => {}
  let refuse = false
  await page.route('**/api/whiteboard/video?*', async (route: Route) => {
    if (refuse) return route.abort('failed')

    await new Promise<void>((resolve) => (release = resolve))
    await route.continue()
  })
  return {
    release: () => release(),
    refuse: (refused: boolean) => (refuse = refused),
  }
}

test('a chosen video goes ahead, is sent with words, and is saved whole', async ({ browser }) => {
  await board_linked(browser, async ({ root, cli, file, ipad }) => {
    const film = film_made(root)
    const bytes = fs.readFileSync(film)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    await chat_open(ipad)
    const held = await videos_held(ipad)
    const tile = ipad.getByRole('group', { name: 'Video' })
    const input = ipad.locator('input.attachment__file')
    await expect(input).toHaveAttribute('accept', 'image/*,video/*')

    // The Mac cannot be reached: the tile says so, Send waits, and it can be sent again.
    held.refuse(true)
    await input.setInputFiles(film)
    await expect(tile).toHaveAttribute('data-state', 'failed')
    const unsent = 'The video did not reach the Mac. Send it again.'
    await expect(tile.getByRole('alert')).toHaveText(unsent)
    await field(ipad).fill('Why does the hinge stick here?')
    await expect(send_ready(ipad)).toHaveCount(0)
    await ipad.screenshot({ path: test.info().outputPath('composer-failed.png') })
    held.refuse(false)
    await tile.getByRole('button', { name: 'Send video again' }).click()

    // On its way it shows how far it has gone, and Send waits for it.
    await expect(tile).toHaveAttribute('data-state', 'arriving')
    await expect(tile.getByRole('progressbar', { name: 'Sent' })).toBeVisible()
    await expect(send_ready(ipad)).toHaveCount(0)
    await tile.screenshot({ path: test.info().outputPath('composer-tile-arriving.png') })
    held.release()

    // Arrived, it is held for the message with a frame of it and its length where the browser
    // can play it.
    await expect(tile).toHaveAttribute('data-state', 'kept')
    const framed = await tile.locator('.chat__film img').count()
    const label = await tile.locator('.chat__take-label').textContent()
    expect(label).toMatch(/^Video( · 0:02)?$/)
    await expect(send_ready(ipad)).toHaveCount(1)
    await tile.screenshot({ path: test.info().outputPath('composer-tile.png') })
    await ipad.screenshot({ path: test.info().outputPath('composer.png') })
    await send_ready(ipad).click()

    // Sent, the thread shows it as a tile of its own above the words, a frame where this
    // device drew one. Pressed, it opens whole over everything and plays; Escape puts it away
    // and leaves the chat open.
    const sent = mine(ipad, 'Why does the hinge stick here?')
    const play = sent.getByRole('button', { name: `Play ${label!.toLowerCase()}` })
    await expect(play).toBeVisible()
    await expect(play.locator('img')).toHaveCount(framed)
    await expect(tile).toHaveCount(0)
    await sent.screenshot({ path: test.info().outputPath('thread-tile.png') })
    await ipad.screenshot({ path: test.info().outputPath('thread.png') })
    await film_opened(ipad, play, bytes.length)
    await ipad.screenshot({ path: test.info().outputPath('opened.png') })
    await ipad.keyboard.press('Escape')
    await expect(ipad.getByRole('dialog', { name: 'Video' })).toHaveCount(0)
    await expect(field(ipad)).toBeVisible()

    // The agent is told a video came and saves exactly those bytes, then answers in text.
    const event = await read_event(root, file)
    expect(event.text).toBe('Why does the hinge stick here?')
    expect(event.video).toMatchObject({ type: 'video/webm', bytes: bytes.length, sha256 })
    expect(event.video.seconds === undefined ? 'Video' : 'Video · 0:02').toBe(label)
    const saved = path.join(root, 'saved.webm')
    const bound = ['--binding', file, '--event', event.id]
    expect(cli('whiteboard-video', ...bound, '--out', saved)).toMatchObject({
      code: 'video_saved',
      bytes: bytes.length,
      sha256,
    })
    expect(fs.readFileSync(saved).equals(bytes)).toBe(true)
    const stored = () =>
      fs
        .readdirSync(root, { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith(path.join('videos', sha256)))
    expect(stored()).toHaveLength(1)
    expect(cli('whiteboard-ack', ...bound, '--state', 'received').code).toBe('acknowledged')
    const answer = ['--state', 'updated', '--message', 'It sticks at the second turn.']
    expect(cli('whiteboard-ack', ...bound, ...answer).code).toBe('acknowledged')
    await expect(answers(ipad, 'It sticks at the second turn.')).toBeVisible()

    // Answered, the board lets the video go.
    const again = cli('whiteboard-video', ...bound, '--out', `${saved}.again`)
    expect(again.code).toBe('video_unavailable')
    expect(stored()).toEqual([])

    // The iPad that sent it still has it, after a reload too, and it opens from there. A
    // private WebKit session, as Playwright's is, keeps no file in IndexedDB: there the tile
    // stays and opens nothing.
    await ipad.reload()
    await chat_open(ipad)

    if (test.info().project.name === 'webkit') {
      await expect(sent.locator('.media')).toBeVisible()
      await expect(play).toHaveCount(0)
      return
    }

    await film_opened(ipad, play, bytes.length)
    await ipad.getByRole('dialog', { name: 'Video' }).getByRole('button', { name: 'Close' }).click()
    await expect(ipad.getByRole('dialog', { name: 'Video' })).toHaveCount(0)
  })
})

// On 2026-12-10 a video on its way was let go as soon as the person opened Home or another
// board: the board's chat ended, and its video with it. The page holds it now.
test('a video on its way goes on while Home is open, and is held on return', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, file, ipad, session }) => {
    const film = film_made(root)
    const sha256 = createHash('sha256').update(fs.readFileSync(film)).digest('hex')
    await chat_open(ipad)
    const held = await videos_held(ipad)
    const tile = ipad.getByRole('group', { name: 'Video' })
    const boards = ipad.getByRole('complementary', { name: 'Boards' })
    const board = boards.locator(`[data-board="${session}"] .rail__link`)
    const away = async () => {
      await ipad.getByRole('button', { name: 'Boards', exact: true }).click()
      await boards.getByRole('link', { name: 'Home' }).click()
      await expect(tile).toHaveCount(0)
    }
    const back = async () => {
      await board.click()
      await chat_open(ipad)
    }
    await ipad.locator('input.attachment__file').setInputFiles(film)
    await expect(tile).toHaveAttribute('data-state', 'arriving')

    // Back while it is still on its way: it is shown going, and Send waits for it.
    await away()
    await back()
    await expect(tile).toHaveAttribute('data-state', 'arriving')
    await expect(send_ready(ipad)).toHaveCount(0)

    // It arrives while Home is open: back on the board, it is held for the message.
    await away()
    const arrived = ipad.waitForResponse((answer) => answer.url().includes('/video?'))
    held.release()
    expect((await arrived).status()).toBe(200)
    await back()
    await expect(tile).toHaveAttribute('data-state', 'kept')
    await field(ipad).fill('Held through Home')
    await send_ready(ipad).click()
    await expect(mine(ipad, 'Held through Home')).toBeVisible()
    const event = await read_event(root, file)
    expect(event.video).toMatchObject({ sha256 })
  })
})

// The video pressed opens whole: the very bytes sent, played from this device.
async function film_opened(page: Page, play: Locator, bytes: number) {
  await play.click()
  const video = page.getByRole('dialog', { name: 'Video' }).locator('video')
  await expect(video).toBeVisible()
  const src = await video.getAttribute('src')
  expect(src).toMatch(/^blob:/)
  const size = await page.evaluate(async (url) => (await (await fetch(url)).blob()).size, src!)
  expect(size).toBe(bytes)
}
