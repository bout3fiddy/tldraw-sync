// Historical SVG measurements remain in results.json. Only the detached native control runs.
export const native_control = {
  name: 'native-control',
  boundary: 'one store change applying the view to the painted page, plus two frames',

  async open(browser, board, viewport) {
    const page = await browser.newPage({ viewport })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message.slice(0, 200)))
    const started = Date.now()
    await page.goto(board.control_url)
    await page.waitForFunction(() => window.__control !== undefined)
    await page.evaluate(
      ([text, revision]) => window.__control.start(text, revision),
      [board.scene_text, board.revision],
    )
    return { page, errors, startup_ms: Date.now() - started }
  },

  show(session, view) {
    return session.page.evaluate((state) => window.__control.show(state), view.state)
  },

  async show_quick(session, views) {
    for (const view of views.slice(0, -1)) {
      await session.page.evaluate((state) => window.__control.apply(state), view.state)
    }

    return native_control.show(session, views[views.length - 1])
  },

  shape_box(session, scene_id) {
    return session.page.evaluate((id) => window.__control.shape_box(id), scene_id)
  },

  async close(session) {
    await session.page.close()
  },
}

export const renderers = [native_control]
