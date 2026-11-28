// An unsupported root must not open a socket, claim a pairing or upload a partial PNG.
import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { command } from './whiteboard_board'

test('both roles refuse unsupported servers before connecting or writing', async ({
  page,
}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'unsupported-board-'))
  const side_effects: string[] = []
  page.on('websocket', () => side_effects.push('sync'))
  page.on('request', (request) => {
    if (request.method() !== 'GET') side_effects.push(request.method())
  })

  try {
    expect(command(root, 'start', '--no-open').status).toBe('success')
    const before = command(root, 'status')

    // Model a prior unmarked daemon serving the same client without a native guarantee.
    await page.route('**/s/default{,/draw}', async (route) => {
      const response = await route.fetch()
      const html = await response.text()
      expect(html).toContain('data-board-native="true"')
      await route.fulfill({ response, body: html.replace('data-board-native="true"', '') })
    })

    for (const suffix of ['', '/draw']) {
      await page.goto(`${new URL(before.stage_url).origin}/s/default${suffix}`)
      await expect(page.getByRole('status')).toContainText('Unsupported board')
      await expect(page.locator('.tl-canvas, .rail, .strip')).toHaveCount(0)
    }

    expect(side_effects).toEqual([])
    expect(command(root, 'status')).toMatchObject({
      document_hash: before.document_hash,
      pen_connected: false,
      stage_connected: false,
    })
  } finally {
    command(root, 'stop')
    fs.rmSync(root, { recursive: true, force: true })
  }
})
