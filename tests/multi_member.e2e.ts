import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { marker_write } from './native_marker'
import {
  answers,
  board_linked,
  chat_open,
  chat_send,
  lanes,
  loose_send,
  mine,
  soon,
} from './whiteboard_board'

test.use({ trace: 'off' })

function listener(root: string, binding: string) {
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', binding, '--jsonl']
  const child = spawn(process.env.BUN ?? 'bun', args, {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  })
  const exited = once(child, 'close')
  const lines: { id: string; text: string }[] = []
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (lines.length >= 8) throw Error('Unexpected repeated delivery')

    lines.push(JSON.parse(line))
  })
  return { child, lines, exited }
}

test('for words that name no agent, live listeners compete and only the winner can answer', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, cli, session, ipad, file }) => {
    const target = ['--session', session]
    const files = [file, path.join(root, 'second.json')]
    const joined = cli('whiteboard-join', ...target, '--label', 'Second', '--out', files[1])
    expect(joined.code).toBe('joined')
    const list = () => cli('whiteboard-members', ...target)
    const ids = ['initial', joined.member]
    expect(list().members.map((m: { id: string }) => m.id)).toEqual(ids)
    const ack = (i: number, id: string, state: string, ...rest: string[]) =>
      cli('whiteboard-ack', '--binding', files[i], '--event', id, '--state', state, ...rest).code
    const finish = (i: number, id: string, reply: string) => {
      expect(ack(i, id, 'received')).toBe('acknowledged')
      expect(ack(i, id, 'updated', '--message', reply)).toBe('acknowledged')
    }
    await ipad.reload()
    await chat_open(ipad)
    await expect(ipad.locator('.chat__foot select')).toHaveCount(0)
    const lane = (i: number) => lanes(ipad).nth(i)
    await expect(lanes(ipad)).toHaveText(['Agent', 'Second'])
    await loose_send(ipad, session, 'While nobody is listening')

    // Words nobody has taken are in every lane, so they are never out of sight.
    await expect(mine(ipad, 'While nobody is listening')).toHaveCount(1)
    await lane(1).click()
    await expect(mine(ipad, 'While nobody is listening')).toHaveCount(1)
    const b = listener(root, files[1]!)
    const readers = [b]

    try {
      await expect.poll(() => b.lines.map((e) => e.text)).toEqual(['While nobody is listening'])
      finish(1, b.lines[0]!.id, 'Caught up')
      await loose_send(ipad, session, 'Only B is online')
      await expect.poll(() => b.lines.length).toBe(2)
      const id = b.lines[1]!.id
      expect(ack(0, id, 'received')).toBe('unknown_event')
      finish(1, id, 'Here')
      await expect(answers(ipad, 'Here')).toContainText('Second')
      const a = listener(root, files[0]!)
      readers.unshift(a)
      await expect.poll(() => list().listening?.length).toBe(2)
      await loose_send(ipad, session, 'Both listeners ready')
      const deliveries = (text: string) =>
        readers.flatMap((r) => r.lines.filter((e) => e.text === text))
      await expect.poll(() => deliveries('Both listeners ready').length).toBe(1)
      const race = deliveries('Both listeners ready')[0]!
      const winner = a.lines.includes(race) ? 0 : 1
      const sibling = 1 - winner
      expect(ack(sibling, race.id, 'received')).toBe('unknown_event')
      expect(ack(winner, race.id, 'received')).toBe('acknowledged')
      await loose_send(ipad, session, 'One listener busy')
      await expect.poll(() => readers[sibling]!.lines.at(-1)?.text).toBe('One listener busy')
      const next = readers[sibling]!.lines.at(-1)!.id
      readers[winner]!.child.kill('SIGKILL')
      await soon(readers[winner]!.exited)
      readers[winner] = listener(root, files[winner]!)
      await expect.poll(() => readers[winner]!.lines.map((line) => line.id)).toEqual([race.id])
      finish(winner, race.id, 'Answered once')
      expect(ack(winner, race.id, 'updated', '--message', 'Answered once')).toBe('acknowledged')
      await lane(winner).click()
      await expect(answers(ipad, 'Answered once')).toHaveCount(1)
      const revision = list().revision
      expect(cli('whiteboard-revoke', ...target, '--member', ids[sibling], '--revision', revision)
        .code).toBe('revoked')
      expect((await soon(readers[sibling]!.exited))[0]).toBe(1)
      expect(ack(sibling, next, 'updated', '--message', 'late')).toBe('not_authorized')
      const bound = (name: string, ...args: string[]) =>
        cli(`whiteboard-${name}`, '--binding', files[winner]!, ...args)
      marker_write(root, bound, 'Still connected', 160)
      await ipad.reload()
      await chat_open(ipad)
      await expect(answers(ipad, 'Here')).toContainText('Second')
      expect(readers[winner]!.lines).toHaveLength(1)
    } finally {
      for (const reader of readers) reader.child.kill('SIGTERM')

      await soon(Promise.all(readers.map((r) => r.exited)))
    }
  })
})

test('each agent has its own conversation: the lane on screen is read and written to', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, cli, session, ipad, file }) => {
    const files = [file, path.join(root, 'second.json')]
    const join = ['whiteboard-join', '--session', session, '--label', 'Second', '--out', files[1]!]
    expect(cli(...join).code).toBe('joined')
    const ack = (i: number, id: string, state: string, ...rest: string[]) =>
      cli('whiteboard-ack', '--binding', files[i], '--event', id, '--state', state, ...rest).code
    const readers = files.map((binding) => listener(root, binding!))
    const texts = (i: number) => readers[i]!.lines.map((line) => line.text)
    const field = ipad.getByRole('textbox', { name: 'Message to agent' })
    const names = ipad.getByRole('group', { name: 'Send to' }).getByRole('button')
    const lane = (name: string) => lanes(ipad).filter({ hasText: name })
    const open = (name: string) => expect(lane(name)).toHaveAttribute('aria-pressed', 'true')

    try {
      await ipad.reload()
      await chat_open(ipad)
      await expect(lanes(ipad)).toHaveText(['Agent', 'Second'])
      await open('Agent')
      await expect(field).toHaveAttribute('placeholder', /^Message Agent about /)
      await expect(names).toHaveCount(0)

      // The chips lie in one row at the head, over the messages and clear of the field.
      const chips = [await lane('Agent').boundingBox(), await lane('Second').boundingBox()]
      expect(Math.abs(chips[0]!.y - chips[1]!.y)).toBeLessThan(2)
      expect(chips[0]!.y + chips[0]!.height).toBeLessThan((await field.boundingBox())!.y)

      // Typed: the names open as a list on the field, and narrow. The arrow keys move the
      // mark, round the ends; in an empty field an arrow opens the list, so no @ need be typed.
      await field.fill('@')
      await expect(names).toHaveText(['Agent', 'Second'])
      await expect(names.first()).toHaveAttribute('data-next', 'true')
      const rows = [await names.nth(0).boundingBox(), await names.nth(1).boundingBox()]
      expect(rows[1]!.y).toBeGreaterThan(rows[0]!.y + rows[0]!.height - 2)
      await ipad.screenshot({ path: test.info().outputPath('list.png') })
      await field.press('ArrowDown')
      await expect(names.nth(1)).toHaveAttribute('data-next', 'true')
      await expect(names.first()).toHaveAttribute('data-next', 'false')
      await field.press('ArrowDown')
      await expect(names.first()).toHaveAttribute('data-next', 'true')
      await field.press('ArrowUp')

      // Enter takes the marked name: the chat turns to that conversation, and the name
      // does not stay in the words.
      await field.press('Enter')
      await expect(field).toHaveValue('')
      await open('Second')
      await lane('Agent').click()
      await open('Agent')
      await field.press('ArrowDown')
      await expect(field).toHaveValue('@')
      await expect(names.first()).toHaveAttribute('data-next', 'true')
      await field.fill('@se')
      await expect(names).toHaveText(['Second'])
      await field.press('Enter')
      await expect(field).toHaveValue('')
      await open('Second')
      await expect(field).toHaveAttribute('placeholder', /^Message Second about /)
      await ipad.screenshot({ path: test.info().outputPath('lane.png') })

      // Each agent has its own colour, the same on its chip and over its answers.
      const tint = (el: Element) => getComputedStyle(el).getPropertyValue('--agent').trim()
      const tints = [await lane('Agent').evaluate(tint), await lane('Second').evaluate(tint)]
      expect(tints[0]).not.toBe(tints[1])

      // Words written in a lane go to its agent alone, and are read there without its name.
      await field.pressSequentially('first')
      await field.press('Enter')
      await expect.poll(() => texts(1)).toEqual(['@Second first'])
      await expect(mine(ipad, 'first')).toHaveText(/^first/)

      // Second is busy with that one. More for it reaches it at once, and the other agent
      // is given none of it.
      expect(ack(1, readers[1]!.lines[0]!.id, 'received')).toBe('acknowledged')
      await chat_send(ipad, 'while busy')
      await expect.poll(() => texts(1)).toEqual(['@Second first', '@Second while busy'])
      expect(texts(0)).toEqual([])

      // Another conversation, chosen by its chip: the words already written go there, and
      // what was said to Second is not in it.
      await field.fill('for the first agent')
      await lane('Agent').click()
      await open('Agent')
      await expect(field).toHaveValue('for the first agent')
      await expect(mine(ipad, 'first')).toHaveCount(0)
      await field.press('Enter')
      await expect.poll(() => texts(0)).toEqual(['@Agent for the first agent'])
      await expect(mine(ipad, 'for the first agent')).toHaveCount(1)
      expect(texts(1)).toHaveLength(2)

      // An agent that says it is working is shown so on its chip, and no longer once it
      // answers. Its answer waits in its own lane, counted on the chip until it is read.
      const second = lane('Second')
      await expect(second).toHaveAttribute('data-working', 'false')
      expect(ack(1, readers[1]!.lines[0]!.id, 'working')).toBe('acknowledged')
      await expect(second).toHaveAttribute('data-working', 'true')
      await expect(second).toHaveAccessibleName('Second, working')
      await expect(lane('Agent')).toHaveAttribute('data-working', 'false')
      await ipad.screenshot({ path: test.info().outputPath('working.png') })
      const done = ['--message', 'Done']
      expect(ack(1, readers[1]!.lines[0]!.id, 'updated', ...done)).toBe('acknowledged')
      await expect(second).toHaveAttribute('data-working', 'false')
      await expect(second.locator('.chat__agent-unread')).toHaveText('1')
      await expect(second).toHaveAccessibleName('Second, 1 new answer')
      await expect(answers(ipad, 'Done')).toHaveCount(0)
      await ipad.screenshot({ path: test.info().outputPath('unread.png') })
      await second.click()
      await expect(answers(ipad, 'Done')).toHaveCount(1)
      await expect(second.locator('.chat__agent-unread')).toHaveCount(0)
      expect(await answers(ipad, 'Done').evaluate(tint)).toBe(tints[1])
      await expect(mine(ipad, 'for the first agent')).toHaveCount(0)

      // The lane chosen is kept by this device.
      await ipad.reload()
      await chat_open(ipad)
      await open('Second')
      await ipad.screenshot({ path: test.info().outputPath('colours.png') })
    } finally {
      for (const reader of readers) reader.child.kill('SIGTERM')

      await soon(Promise.all(readers.map((r) => r.exited)))
    }
  })
})

test('more agents than fit are scrolled sideways, and the row fades where more wait', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, cli, session, ipad }) => {
    const names = ['Second', 'Researcher', 'Designer', 'Reviewer', 'Claude main', 'Tester']

    for (const label of names) {
      const out = path.join(root, `${label}.json`)
      const joined = cli('whiteboard-join', '--session', session, '--label', label, '--out', out)
      expect(joined.code).toBe('joined')
    }

    await ipad.reload()
    await chat_open(ipad)
    const row = ipad.getByRole('group', { name: 'Conversation with' })
    await expect(lanes(ipad)).toHaveCount(7)
    await expect(row).toHaveAttribute('data-before', 'false')
    await expect(row).toHaveAttribute('data-after', 'true')
    expect(await row.evaluate((el) => getComputedStyle(el).touchAction)).toBe('pan-x')

    // A drag along the row is a scroll; the chip chosen from its far end is kept in sight.
    await row.evaluate((el) => el.scrollBy(el.scrollWidth, 0))
    await expect(row).toHaveAttribute('data-before', 'true')
    await expect(row).toHaveAttribute('data-after', 'false')
    await lanes(ipad).last().click()
    await expect(lanes(ipad).last()).toHaveAttribute('aria-pressed', 'true')
    await expect(lanes(ipad).last()).toBeInViewport({ ratio: 1 })
  })
})
