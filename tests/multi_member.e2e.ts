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
  chat_choose,
  chat_pill,
  chat_send,
  chats_list,
  chats_open,
  field_holds,
  loose_send,
  mine,
  pill_name,
  room,
  room_names,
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
    const lane = (i: number) => chat_choose(ipad, ['Agent', 'Second'][i]!)
    await chats_open(ipad)
    await expect(room_names(ipad)).toHaveText(['Agent', 'Second'])
    await chat_pill(ipad).click()
    await loose_send(ipad, session, 'While nobody is listening')

    // Words nobody has taken are in every lane, so they are never out of sight.
    await expect(mine(ipad, 'While nobody is listening')).toHaveCount(1)
    await lane(1)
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
      await lane(winner)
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
    const choose = (name: string) => chat_choose(ipad, name)
    const open = (name: string) => expect(pill_name(ipad)).toHaveText(name)
    const pill = chat_pill(ipad)

    try {
      await ipad.reload()
      await chat_open(ipad)
      await open('Agent')
      await expect(field).toHaveAttribute('aria-placeholder', 'Message')
      await expect(names).toHaveCount(0)

      // The chat open is named by one pill at the head, the other chat a disc beside its name,
      // over the messages and clear of the field. Touched, it lists both chats.
      const head = (await pill.boundingBox())!
      expect(head.height).toBeLessThanOrEqual(44)
      expect(head.y + head.height).toBeLessThan((await field.boundingBox())!.y)
      await expect(pill.locator('.chat__switch-others .chat__disc')).toHaveCount(1)
      await chats_open(ipad)
      await expect(room_names(ipad)).toHaveText(['Agent', 'Second'])
      await expect(room(ipad, 'Agent')).toHaveAttribute('aria-current', 'true')

      // Open, the list is the chat's whole body: the pill is its title, and the thread and the
      // field wait unseen below it, so nothing lies across the list.
      await expect(pill).toHaveText('Chats')
      await expect(field).toBeHidden()
      const list = (await chats_list(ipad).boundingBox())!
      expect(list.y + list.height).toBeGreaterThan(ipad.viewportSize()!.height - 40)
      await ipad.screenshot({ path: test.info().outputPath('chats.png') })
      await pill.click()
      await expect(chats_list(ipad)).toHaveCount(0)
      await expect(field).toBeVisible()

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
      await field_holds(field, '')
      await open('Second')
      await choose('Agent')
      await field.press('ArrowDown')
      await field_holds(field, '@')
      await expect(names.first()).toHaveAttribute('data-next', 'true')
      await field.fill('@se')
      await expect(names).toHaveText(['Second'])
      await field.press('Enter')
      await field_holds(field, '')
      await open('Second')
      await expect(field).toHaveAttribute('aria-placeholder', 'Message')
      await ipad.screenshot({ path: test.info().outputPath('lane.png') })

      // Each agent has its own colour, the same in the list, on the pill and over its answers.
      const tint = (el: Element) => getComputedStyle(el).getPropertyValue('--agent').trim()
      await chats_open(ipad)
      const tints = [
        await room(ipad, 'Agent').evaluate(tint),
        await room(ipad, 'Second').evaluate(tint),
      ]
      expect(tints[0]).not.toBe(tints[1])
      await pill.click()
      expect(await pill.evaluate(tint)).toBe(tints[1])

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

      // Each chat keeps its own field. Words written for Second stay in Second's chat, and the
      // first agent's opens with its own words, here none. On 2026-12-10 one field served every
      // chat of a board: words meant for one agent went to whichever chat was on screen.
      await field.fill('for the second, unsent')
      await choose('Agent')
      await field_holds(field, '')
      await expect(mine(ipad, 'first')).toHaveCount(0)
      await field.fill('for the first agent')
      await choose('Second')
      await field_holds(field, 'for the second, unsent')
      await choose('Agent')
      await field_holds(field, 'for the first agent')
      await field.press('Enter')
      await expect.poll(() => texts(0)).toEqual(['@Agent for the first agent'])
      await expect(mine(ipad, 'for the first agent')).toHaveCount(1)
      expect(texts(1)).toHaveLength(2)

      // An agent that says it is working pulses, beside the pill and in the list, and no longer
      // once it answers. Its answer waits in its own chat, counted
      // on the pill until it is read.
      const beside = pill.locator('.chat__switch-others > span')
      await expect(beside).toHaveAttribute('data-working', 'false')
      expect(ack(1, readers[1]!.lines[0]!.id, 'working')).toBe('acknowledged')
      await expect(beside).toHaveAttribute('data-working', 'true')
      await expect(pill).toHaveAttribute('data-working', 'false')

      // Its disc stays filled, so the person never sees another through it, and pulses, with no
      // ring round it to get in the way and no glow.
      const clear = 'rgba(0, 0, 0, 0)'
      const disc = beside.locator('.chat__disc')
      await expect(disc).not.toHaveCSS('background-color', clear)
      await expect(disc).toHaveCSS('animation-name', 'chat-disc-pulses')
      await expect(disc).toHaveCSS('outline-style', 'none')
      await expect(disc).toHaveCSS('box-shadow', 'none')
      expect(await disc.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none')
      await chats_open(ipad)
      await expect(room(ipad, 'Second')).toHaveAttribute('data-working', 'true')
      await expect(room(ipad, 'Second').locator('.chat__disc')).not.toHaveCSS(
        'background-color',
        clear,
      )
      await expect(room(ipad, 'Second')).toHaveAccessibleName(/^Second\W+working/)
      await expect(room(ipad, 'Agent')).toHaveAttribute('data-working', 'false')
      await ipad.screenshot({ path: test.info().outputPath('working.png') })
      await pill.click()
      const done = ['--message', 'Done']
      expect(ack(1, readers[1]!.lines[0]!.id, 'updated', ...done)).toBe('acknowledged')
      await expect(beside).toHaveAttribute('data-working', 'false')
      await expect(pill.locator('.chat__agent-unread')).toHaveText('1')
      await expect(pill).toHaveAccessibleName('Agent, 1 new in other chats. Chats')
      await expect(answers(ipad, 'Done')).toHaveCount(0)
      await chats_open(ipad)
      await expect(room(ipad, 'Second').locator('.chat__room-news')).toHaveText('1 new')
      await ipad.screenshot({ path: test.info().outputPath('unread.png') })
      await choose('Second')
      await expect(answers(ipad, 'Done')).toHaveCount(1)
      await expect(pill.locator('.chat__agent-unread')).toHaveCount(0)
      expect(await answers(ipad, 'Done').evaluate(tint)).toBe(tints[1])
      await expect(mine(ipad, 'for the first agent')).toHaveCount(0)
      await field_holds(field, 'for the second, unsent')

      // The lane chosen is kept by this device, and so are the words of each chat.
      await ipad.reload()
      await chat_open(ipad)
      await open('Second')
      await field_holds(field, 'for the second, unsent')
      await choose('Agent')
      await field_holds(field, '')
      await field.fill('kept for the first')
      await ipad.reload()
      await chat_open(ipad)
      await open('Agent')
      await field_holds(field, 'kept for the first')
      await choose('Second')
      await field_holds(field, 'for the second, unsent')
      await ipad.screenshot({ path: test.info().outputPath('colours.png') })

      // Second is ended from its chat. Its chat stays on screen, and among the earlier ones,
      // and what was read there is still read, through a reload. On 2026-12-09 it was new again
      // and the chat turned to another: both were kept by the agent's name, and a chat goes by
      // its agent's id once the agent has gone.
      await pill.focus()
      await ipad.keyboard.press('Shift+F10')
      const end = ipad.getByRole('group', { name: 'End Second?' })
      await end.getByRole('button', { name: 'End Second' }).click()
      await expect(pill).toHaveAccessibleName(/^Second, not connected/)
      await expect(answers(ipad, 'Done')).toHaveCount(1)
      await expect(pill.locator('.chat__agent-unread')).toHaveCount(0)
      await chats_open(ipad)
      await expect(room(ipad, 'Second')).toHaveAttribute('aria-current', 'true')
      await expect(room(ipad, 'Second').locator('.chat__room-news')).toHaveCount(0)
      await pill.click()
      await ipad.reload()
      await chat_open(ipad)
      await open('Second')
      await expect(pill.locator('.chat__agent-unread')).toHaveCount(0)

      // Its words are its chat's still: a chat is kept by its id, not its agent's name.
      await field_holds(field, 'for the second, unsent')
      await choose('Agent')
      await field_holds(field, 'kept for the first')
    } finally {
      for (const reader of readers) reader.child.kill('SIGTERM')

      await soon(Promise.all(readers.map((r) => r.exited)))
    }
  })
})

test('however many agents, the head stays one line, and the list of chats scrolls', async ({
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
    const pill = chat_pill(ipad)
    expect((await pill.boundingBox())!.height).toBeLessThanOrEqual(44)
    await expect(pill.locator('.chat__switch-others .chat__disc')).toHaveCount(3)
    await chats_open(ipad)
    await expect(room_names(ipad)).toHaveText(['Agent', ...names])

    // The list holds within the screen; the chat chosen from its far end is the one opened.
    const list = chats_list(ipad)
    const sheet = (el: Element) => [el.scrollHeight, el.clientHeight, window.innerHeight]
    const [scroll, client, screen] = await list.evaluate(sheet)
    expect(client).toBeLessThan(screen!)
    expect(scroll).toBeGreaterThanOrEqual(client!)
    expect(await list.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto')
    await room(ipad, 'Tester').scrollIntoViewIfNeeded()
    await chat_choose(ipad, 'Tester')
    await expect(pill).toHaveAccessibleName(/^Tester/)
  })
})
