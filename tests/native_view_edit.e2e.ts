// Author a synthetic study board through the real bound CLI. No imported or live board data.
import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { marker_write } from './native_marker'
import { board_menu } from './one_canvas'
import { board_linked, stroke, type Linked } from './whiteboard_board'

type Json = Record<string, any>
const option = (value: string, label = value) => ({ value, label })
const topics = [
  option('usd', 'Open USD'),
  option('database', 'Database failover'),
  option('wallet', 'Wallet recovery'),
  ...Array.from({ length: 7 }, (_, i) => option(`T${i}`)),
]
const tips = [...topics, option('tips', 'TIPs')]
const pages = ['Overview', 'Likely questions', 'TIPs I', 'TIPs II', 'TIPs III', 'TIPs IV']
const when = (control: string, ...values: string[]) => ({ control, values })
const tap = (control: string, value: string) => ({ control, value })
const by_name = (scene: Json, name: string): Json =>
  scene.records.find((record: Json) => record.meta.fixture === name)

function host(board: Linked) {
  const file = path.join(board.root, 'tabs.json')
  const read = () => {
    const result = board.bound('scene')
    expect(result.code).toBe('scene_read')
    return JSON.parse(fs.readFileSync(result.scene_path, 'utf8')) as Json
  }
  const edit = (scene: Json, controls: Json[], parts: Json = {}) => {
    const body = {
      base_sequence: scene.base_sequence,
      adds: [],
      updates: [],
      deletes: [],
      view_controls: { base_hash: scene.view_controls.base_hash, controls },
      ...parts,
    }
    fs.writeFileSync(file, JSON.stringify(body))
    return board.bound('edit', '--file', file)
  }
  return { read, edit }
}

function card(template: Json, label: string, slot: number, view: Json): Json {
  const richText = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: label }] }],
  }
  return {
    ...template,
    id: `shape:new-card${slot}`,
    index: `a${slot.toString(36)}`,
    x: (slot % 4) * 160,
    y: Math.floor(slot / 4) * 110,
    props: { ...template.props, richText },
    meta: { fixture: label, view },
  }
}

// The six original Open USD pages have distinct page values; each TIPs page advances to
// the next via an authored tap. Other topics have their own content and canvas buttons.
function seed(board: Linked, cli: ReturnType<typeof host>) {
  marker_write(board.root, board.bound, 'Study', -160)
  const scene = cli.read()
  expect(scene.records.some((r: Json) => r.typeName === 'document')).toBe(false)
  expect(Object.keys(scene.hashes)).not.toContain('document:document')
  const template = by_name(scene, 'Study')
  const adds = pages.map((label, i) =>
    card(template, label, i, {
      visible_when: [
        when('topic', 'usd'),
        when('section', i < 2 ? `s${i}` : 'notes'),
        ...(i >= 2 ? [when('page', `p${i}`)] : []),
      ],
      ...(i >= 2 && { on_tap: tap('page', `p${2 + ((i - 1) % 4)}`) }),
    }),
  )

  for (const { value, label } of topics.slice(0, 3)) {
    adds.push(card(template, `Go: ${label}`, adds.length, { on_tap: tap('topic', value) }))

    if (value !== 'usd')
      adds.push(
        card(template, label, adds.length, {
          visible_when: [when('topic', value)],
        }),
      )
  }

  const controls = [
    { id: 'topic', kind: 'choice', label: 'Topic', options: topics },
    {
      id: 'section',
      kind: 'choice',
      label: 'Open USD section',
      options: [option('s0', pages[0]), option('s1', pages[1]), option('notes', 'TIPs')],
    },
    {
      id: 'page',
      kind: 'steps',
      label: 'TIPs page',
      options: pages.slice(2).map((p, i) => option(`p${i + 2}`, p)),
    },
  ]
  const result = cli.edit(scene, controls, { adds })
  expect(result.code, result.message).toBe('edit_written')
  return cli.read()
}

function topic_controls(scene: Json, options: typeof topics) {
  return scene.view_controls.controls.map((c: Json) => (c.id === 'topic' ? { ...c, options } : c))
}

function retags(scene: Json) {
  return pages.slice(2).map((label, i) => {
    const old = by_name(scene, label)
    const visible_when = [when('topic', 'tips'), when('page', `p${i + 2}`)]
    const meta = { ...old.meta, view: { ...old.meta.view, visible_when } }
    return { record: { ...old, meta }, base_hash: scene.hashes[old.id] }
  })
}

async function choose(page: Page, control: string, name: string) {
  await board_menu(page, 'Drawing views…')
  await page
    .getByRole('radiogroup', { name: control, exact: true })
    .getByRole('radio', { name, exact: true })
    .click()
  await page.getByRole('button', { name: 'Done' }).click()
}

const painted = (page: Page, scene: Json, name: string) =>
  page.locator(`.surface .tl-shape[data-shape-id="${by_name(scene, name).id}"]`)

async function tap_card(page: Page, scene: Json, name: string) {
  const shape = painted(page, scene, name)
  await expect(shape).toBeVisible()
  const box = (await shape.boundingBox())!
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
}

test('one CLI revision moves four Open USD pages into TIPs with their navigation', async ({
  browser,
}) => {
  await board_linked(browser, async (board) => {
    const { ipad, stage } = board
    const cli = host(board)
    const before = seed(board, cli)
    await board_menu(ipad, 'Fit drawing')
    await choose(ipad, 'Open USD section', 'TIPs')
    await expect(painted(ipad, before, 'TIPs I')).toBeVisible()
    const controls = topic_controls(before, tips).map((c: Json) =>
      c.id === 'section'
        ? { ...c, options: c.options.filter((o: Json) => o.value !== 'notes') }
        : c,
    )
    const updates = retags(before)
    const button = card(by_name(before, 'Study'), 'Go: TIPs', 12, { on_tap: tap('topic', 'tips') })
    const parts = { updates, adds: [button] }
    const moved = cli.edit(before, controls, parts)
    expect(moved.code, moved.message).toBe('edit_written')
    expect(cli.edit(before, controls, parts).code).toBe('edit_replayed')
    const after = cli.read()
    expect(after.view_controls.controls[0].options).toEqual(tips)

    for (const record of before.records) {
      if (!updates.some((u) => u.record.id === record.id)) {
        expect(after.hashes[record.id]).toBe(before.hashes[record.id])
      }
    }

    await expect(painted(ipad, before, 'TIPs I')).toHaveCount(0)
    await expect(painted(stage, after, 'Overview')).toBeVisible()
    await tap_card(ipad, after, 'Go: TIPs')

    for (const name of pages.slice(2)) await tap_card(ipad, after, name)

    await expect(painted(ipad, after, 'TIPs I')).toBeVisible()
    await expect(painted(stage, after, 'Overview')).toBeVisible()
    await choose(stage, 'Open USD section', 'Likely questions')
    await expect(painted(stage, after, 'Likely questions')).toBeVisible()

    for (const name of ['Database failover', 'Wallet recovery']) {
      await tap_card(ipad, after, `Go: ${name}`)
      await expect(painted(ipad, after, name)).toBeVisible()
      await expect(painted(ipad, after, 'TIPs I')).toHaveCount(0)
    }

    expect(cli.read()).toEqual(after)

    await ipad.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(painted(ipad, after, 'Go: TIPs')).toHaveCount(0)
    const undone = cli.read()
    expect([undone.view_controls, undone.hashes]).toEqual([before.view_controls, before.hashes])
    await ipad.getByRole('button', { name: 'Redo', exact: true }).click()
    await expect(painted(ipad, after, 'Go: TIPs')).toBeVisible()
    const redone = cli.read()
    expect([redone.view_controls, redone.hashes]).toEqual([after.view_controls, after.hashes])

    const expanded = [...tips, option('extra'), option('last')]
    expect(cli.edit(redone, topic_controls(redone, expanded)).code).toBe('edit_written')
    const full = cli.read()
    expect(full.view_controls.controls[0].options).toEqual(expanded)
    const unrelated = by_name(full, 'Study')
    const update = { record: { ...unrelated, y: 5 }, base_hash: full.hashes[unrelated.id] }

    for (const [base, options, code] of [
      [
        full,
        Array.from({ length: 500 }, (_, i) => option(`v${i}`, '界'.repeat(60))),
        'invalid_request',
      ],
      [full, [...tips, tips[0]!], 'invalid_request'],
      [full, topics, 'conflict'],
      [redone, tips, 'conflict'],
    ] as const) {
      expect(cli.edit(base, topic_controls(base, options), { updates: [update] }).code).toBe(code)
      expect(cli.read()).toEqual(full)
    }

    const document = { id: 'document:document', typeName: 'document', meta: {} }
    const forbidden = { record: document, base_hash: full.view_controls.base_hash }
    expect(cli.edit(full, full.view_controls.controls, { updates: [forbidden] }).code).toBe(
      'invalid_request',
    )
    expect(board.cli('stop').status).toBe('success')
    const port = new URL(board.origin).port
    expect(board.cli('start', '--port', port, '--no-open').status).toBe('success')
    expect(cli.read()).toEqual(full)
    expect(cli.edit(before, controls, parts).code).toBe('edit_replayed')
    expect(cli.read()).toEqual(full)
  })
})

test('last topic is reachable and ink keeps every active condition', async ({ browser }) => {
  await board_linked(browser, async (board) => {
    const { ipad } = board
    const cli = host(board)
    marker_write(board.root, board.bound, 'Guide', 0)
    const base = cli.read()
    const options = Array.from({ length: 24 }, (_, i) => option(`Topic-${i + 1}`))
    const flags = Array.from({ length: 9 }, (_, i) => ({
      id: `f${i}`,
      kind: 'toggle',
      label: `Flag ${i}`,
    }))
    const controls = [{ id: 'topic', label: 'Topic', kind: 'choice', options }, ...flags]
    const visible_when = [when('topic', 'Topic-24'), ...flags.map((flag) => when(flag.id, 'off'))]
    const add = card(by_name(base, 'Guide'), 'Last topic', 1, { visible_when })
    const result = cli.edit(base, controls, { adds: [add] })
    expect(result.code, result.message).toBe('edit_written')
    const written = cli.read()
    expect(written.view_controls.controls).toEqual(controls)
    await board_menu(ipad, 'Fit drawing')
    const last = painted(ipad, written, 'Last topic')
    const choose_last = async () => {
      await board_menu(ipad, 'Drawing views…')
      const group = ipad.getByRole('radiogroup', { name: 'Topic' })
      expect(await group.getByRole('radio').count()).toBeLessThan(options.length)
      await ipad.getByRole('button', { name: 'Next options: Topic' }).click()
      await group.getByRole('radio', { name: 'Topic-24', exact: true }).click()
      await ipad.getByRole('button', { name: 'Done' }).click()
    }
    await expect(last).toHaveCount(0)
    await choose_last()
    await expect(last).toBeVisible()
    await stroke(ipad, { x: 320, y: 500 }, { x: 24, y: 16 })
    const ink_record = () => cli.read().records.find((r: Json) => r.type === 'draw')
    await expect.poll(() => ink_record()?.props.isComplete).toBe(true)
    const ink = ink_record()
    expect(ink.meta.view).toEqual({ visible_when })
    const drawn = ipad.locator(`.surface .tl-shape[data-shape-id="${ink.id}"]`)
    await expect(drawn).toBeVisible()
    await board_menu(ipad, 'Drawing views…')
    const group = ipad.getByRole('radiogroup', { name: 'Topic' })
    await group.getByRole('radio', { name: 'Topic-24', exact: true }).press('Home')
    await expect(group.getByRole('radio', { name: 'Topic-1', exact: true })).toBeFocused()
    await ipad.getByRole('button', { name: 'Done' }).click()
    await expect(drawn).toHaveCount(0)
    await choose_last()
    await expect(drawn).toBeVisible()

    const flip = async () => {
      await board_menu(ipad, 'Drawing views…')
      await ipad.getByRole('button', { name: 'Next controls' }).click()
      await ipad.getByRole('switch', { name: 'Flag 8', exact: true }).click()
      await ipad.getByRole('button', { name: 'Done' }).click()
    }
    await flip()
    await expect(drawn).toHaveCount(0)
    await flip()
    await expect(drawn).toBeVisible()
    await ipad.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(drawn).toHaveCount(0)
    await ipad.getByRole('button', { name: 'Redo', exact: true }).click()
    await expect(drawn).toBeVisible()
    await expect.poll(() => ink_record()?.meta.view).toEqual({ visible_when })
    await ipad.reload()
    await board_menu(ipad, 'Fit drawing')
    await expect(drawn).toHaveCount(0)
    await choose_last()
    await expect(drawn).toBeVisible()
  })
})
