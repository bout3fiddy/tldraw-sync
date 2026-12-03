import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { marker_write } from './native_marker'
import { answers, board_linked, chat_open, chat_send, soon } from './whiteboard_board'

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

test('Send needs no recipient; live listeners compete and only the winner can answer', async ({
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
    await expect(ipad.getByRole('button', { name: /address|recipient/i })).toHaveCount(0)
    const sending = ipad.waitForRequest((r) => r.url().includes('/event/v2?'))
    await chat_send(ipad, 'While nobody is listening')
    expect(Object.keys((await sending).postDataJSON()).sort()).toEqual([
      'include_sketch', 'kind', 'request_id', 'text',
    ])
    const b = listener(root, files[1]!)
    const readers = [b]

    try {
      await expect.poll(() => b.lines.map((e) => e.text)).toEqual(['While nobody is listening'])
      finish(1, b.lines[0]!.id, 'Caught up')
      await chat_send(ipad, 'Only B is online')
      await expect.poll(() => b.lines.length).toBe(2)
      const id = b.lines[1]!.id
      expect(ack(0, id, 'received')).toBe('unknown_event')
      finish(1, id, 'Here')
      await expect(answers(ipad, 'Here')).toContainText('Second')
      const a = listener(root, files[0]!)
      readers.unshift(a)
      await expect.poll(() => list().listening?.length).toBe(2)
      await chat_send(ipad, 'Both listeners ready')
      const deliveries = (text: string) =>
        readers.flatMap((r) => r.lines.filter((e) => e.text === text))
      await expect.poll(() => deliveries('Both listeners ready').length).toBe(1)
      const race = deliveries('Both listeners ready')[0]!
      const winner = a.lines.includes(race) ? 0 : 1
      const sibling = 1 - winner
      expect(ack(sibling, race.id, 'received')).toBe('unknown_event')
      expect(ack(winner, race.id, 'received')).toBe('acknowledged')
      await chat_send(ipad, 'One listener busy')
      await expect.poll(() => readers[sibling]!.lines.at(-1)?.text).toBe('One listener busy')
      const next = readers[sibling]!.lines.at(-1)!.id
      readers[winner]!.child.kill('SIGKILL')
      await soon(readers[winner]!.exited)
      readers[winner] = listener(root, files[winner]!)
      await expect.poll(() => readers[winner]!.lines.map((line) => line.id)).toEqual([race.id])
      finish(winner, race.id, 'Answered once')
      expect(ack(winner, race.id, 'updated', '--message', 'Answered once')).toBe('acknowledged')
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

test('a message that names an agent reaches that agent alone, at once, even while it is busy', async ({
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

    try {
      await ipad.reload()
      await chat_open(ipad)
      await expect(names).toHaveText(['Agent', 'Second'])

      // Typed: the names narrow, Enter finishes the name, and the next Enter sends.
      await field.fill('@')
      await expect(names).toHaveText(['Agent', 'Second'])
      await expect(names.first()).toHaveAttribute('data-next', 'true')
      const rows = [await names.nth(0).boundingBox(), await names.nth(1).boundingBox()]
      expect(rows[1]!.y).toBeGreaterThan(rows[0]!.y + rows[0]!.height - 2)
      await ipad.screenshot({ path: test.info().outputPath('list.png') })
      // The arrow keys move the mark, round the ends, and Enter takes the marked name. In an
      // empty field an arrow opens the list, so no @ need be typed.
      await field.press('ArrowDown')
      await expect(names.nth(1)).toHaveAttribute('data-next', 'true')
      await expect(names.first()).toHaveAttribute('data-next', 'false')
      await field.press('ArrowDown')
      await expect(names.first()).toHaveAttribute('data-next', 'true')
      await field.press('ArrowUp')
      await field.press('Enter')
      await expect(field).toHaveValue('@Second ')
      await field.fill('')
      await field.press('ArrowDown')
      await expect(field).toHaveValue('@')
      await expect(names.first()).toHaveAttribute('data-next', 'true')
      await field.fill('@se')
      await expect(names).toHaveText(['Second'])
      await field.press('Enter')
      await expect(field).toHaveValue('@Second ')
      await expect(names.filter({ hasText: 'Second' })).toHaveAttribute('aria-pressed', 'true')
      await ipad.screenshot({ path: test.info().outputPath('addressed.png') })

      // Each agent has its own colour, the same beside the field and over its answers.
      const tint = (el: Element) => getComputedStyle(el).getPropertyValue('--agent').trim()
      const tints = [await names.nth(0).evaluate(tint), await names.nth(1).evaluate(tint)]
      expect(tints[0]).not.toBe(tints[1])
      await field.pressSequentially('first')
      await field.press('Enter')
      await expect.poll(() => texts(1)).toEqual(['@Second first'])

      // Second is busy with that one. More for it reaches it at once, and the other agent
      // is given none of it.
      expect(ack(1, readers[1]!.lines[0]!.id, 'received')).toBe('acknowledged')
      await chat_send(ipad, '@second while busy')
      await expect.poll(() => texts(1)).toEqual(['@Second first', '@second while busy'])
      expect(texts(0)).toEqual([])

      // Words for nobody go to the agent with nothing in hand, not the busy one.
      await chat_send(ipad, 'for whoever is free')
      await expect.poll(() => texts(0)).toEqual(['for whoever is free'])

      // Chosen by its name: a press addresses the words already written.
      await field.fill('for the first agent')
      await names.filter({ hasText: 'Agent' }).click()
      await expect(field).toHaveValue('@Agent for the first agent')
      await field.press('Enter')
      const first = ['for whoever is free', '@Agent for the first agent']
      await expect.poll(() => texts(0)).toEqual(first)

      // Both are busy: words for nobody still reach one of them, once.
      await chat_send(ipad, 'nobody is free')
      const got = () => [0, 1].filter((i) => texts(i).includes('nobody is free'))
      await expect.poll(() => got().length).toBe(1)
      // An agent that says it is working is shown so on its name, and no longer once it answers.
      const second = names.filter({ hasText: 'Second' })
      await expect(second).toHaveAttribute('data-working', 'false')
      expect(ack(1, readers[1]!.lines[0]!.id, 'working')).toBe('acknowledged')
      await expect(second).toHaveAttribute('data-working', 'true')
      await expect(second).toHaveText('Secondworking')
      await expect(names.filter({ hasText: 'Agent' })).toHaveAttribute('data-working', 'false')
      await ipad.screenshot({ path: test.info().outputPath('working.png') })
      const done = ['--message', 'Done']
      expect(ack(1, readers[1]!.lines[0]!.id, 'updated', ...done)).toBe('acknowledged')
      await expect(second).toHaveAttribute('data-working', 'false')
      expect(texts(1).slice(0, 2)).toEqual(['@Second first', '@second while busy'])
      expect(await answers(ipad, 'Done').evaluate(tint)).toBe(tints[1])
      await ipad.screenshot({ path: test.info().outputPath('colours.png') })
    } finally {
      for (const reader of readers) reader.child.kill('SIGTERM')

      await soon(Promise.all(readers.map((r) => r.exited)))
    }
  })
})
