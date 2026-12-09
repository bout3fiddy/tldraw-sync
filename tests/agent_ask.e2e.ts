// One agent asks another, and the person sees it in the asker's conversation as one line on
// moss: waiting with the question, then folded to who asked whom, opening in place into the
// question and the answer. The asked agent's conversation shows none of it. An agent of another
// board of the project is asked on its own board, where its conversation shows the question.

import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import {
  board_linked,
  chat_choose,
  chat_open,
  chats_open,
  messages,
  room_names,
} from './whiteboard_board'

test.use({ trace: 'off' })

test('what one agent asked another shows in the asker’s conversation and opens', async ({
  browser,
}, info) => {
  await board_linked(browser, async ({ root, cli, session, ipad, file }) => {
    const second = path.join(root, 'second.json')
    const join = ['whiteboard-join', '--session', session, '--label', 'Second', '--out', second]
    expect(cli(...join).code).toBe('joined')
    const question = 'Is the hero gap 48 or 64 on a phone?'
    const key = '018f1f2e-7b3c-7a11-8a22-0123456789ab'
    const ask = ['--to', 'Second', '--message', question, '--idempotency-key', key]
    const asked = cli('whiteboard-ask', '--binding', file, ...ask)
    expect(asked.code).toBe('asked_waiting')
    const line = messages(ipad).locator('.chat__asked')

    await ipad.reload()
    await chat_open(ipad)
    await chats_open(ipad)
    await expect(room_names(ipad)).toHaveText(['Agent', 'Second'])
    await chat_choose(ipad, 'Agent')
    await expect(line).toHaveCount(1)
    await expect(line).toContainText('Agent asked Second')
    await expect(line).toContainText('waiting')
    await expect(line).toContainText(question)
    await ipad.screenshot({ path: info.outputPath('asked-waiting.png') })

    // Handed to Second, naming who asked, and answered with Second's own binding.
    const polled = cli('whiteboard-poll', '--binding', second, '--protocol', '4')
    expect(JSON.stringify(polled)).toContain('"asked_by":"Agent"')
    const ack = (state: string, ...rest: string[]) =>
      cli('whiteboard-ack', '--binding', second, '--event', asked.event, '--state', state, ...rest)
    expect(ack('received').code).toBe('acknowledged')

    // While Second works, what it is doing is read as working, and the read's status stays
    // success: Sprocket waited forever on a status an answer had overwritten.
    expect(ack('working', '--message', 'Measuring the hero gap').code).toBe('acknowledged')
    expect(cli('whiteboard-ask', '--binding', file, '--event', asked.event)).toMatchObject({
      status: 'success',
      code: 'asked_waiting',
      working: 'Measuring the hero gap',
    })

    // A long answer, written as agents write: bold, code and a numbered list.
    const findings = Array.from({ length: 12 }, (_, i) => `${i + 1}. Finding ${i + 1} of the page.`)
    const answer = [
      '**48** on a phone. At `64` the name runs into the lede.',
      ...findings,
    ].join('\n')
    const said = path.join(root, 'answer.md')
    fs.writeFileSync(said, answer)
    expect(ack('updated', '--message-file', said).code).toBe('acknowledged')
    const read = cli('whiteboard-ask', '--binding', file, '--event', asked.event)
    expect(read).toMatchObject({ status: 'success', code: 'asked_answered', answer })

    // Folded to who asked whom; touched, it opens into the question and the answer.
    const head = line.getByRole('button', { name: /Agent asked Second/ })
    await expect(head).toHaveAttribute('aria-expanded', 'false')
    await expect(head).toContainText('answered')
    await expect(line).not.toContainText(question)
    await ipad.screenshot({ path: info.outputPath('asked-folded.png') })
    await head.click()
    await expect(head).toHaveAttribute('aria-expanded', 'true')
    await expect(line.locator('.chat__asked-said > li')).toHaveCount(2)
    await expect(line).toContainText(question)

    // The answer is set as answers are: no marks of its markdown are left in the words.
    const window = line.getByRole('region', { name: 'Second’s answer' })
    await expect(window.locator('strong')).toHaveText('48')
    await expect(window.locator('code')).toHaveText('64')
    await expect(window.locator('ol > li')).toHaveCount(12)
    await expect(window).not.toContainText('**')

    // A few lines tall, it scrolls on its own to the rest, and fades while there is more.
    const sizes = () =>
      window.evaluate((e) => ({ shown: e.clientHeight, whole: e.scrollHeight, top: e.scrollTop }))
    const before = await sizes()
    expect(before.shown).toBeLessThanOrEqual(180)
    expect(before.whole).toBeGreaterThan(before.shown * 1.5)
    await expect(window).toHaveAttribute('data-more', 'true')
    await ipad.screenshot({ path: info.outputPath('asked-open.png') })
    await window.evaluate((e) => e.scrollTo({ top: e.scrollHeight }))
    await expect.poll(async () => (await sizes()).top).toBeGreaterThan(0)
    await expect(window).toHaveAttribute('data-more', 'false')
    await ipad.screenshot({ path: info.outputPath('asked-scrolled.png') })

    // A touch anywhere on the open line closes it: on the answer as on the question.
    await window.locator('ol > li').nth(3).click()
    await expect(head).toHaveAttribute('aria-expanded', 'false')
    await head.click()
    await line.locator('.chat__asked-said > li').first().click()
    await expect(head).toHaveAttribute('aria-expanded', 'false')

    // Closing, it keeps its corners until the fold has gone, then it is a pill again: a pill's
    // round ends on the box while it is still tall drew it as a circle.
    await head.click()
    await expect(line.locator('.chat__asked-said > li')).toHaveCount(2)
    const closing = await line.evaluate(async (li) => {
      li.querySelector<HTMLElement>('.chat__asked-head')!.click()
      await new Promise((frame) => requestAnimationFrame(frame))
      const folding = li.querySelector('.fold[data-open="false"]') !== null
      return { folding, round: getComputedStyle(li).borderTopLeftRadius }
    })
    expect(closing).toEqual({ folding: true, round: '20px' })
    await expect(line.locator('.fold')).toHaveCount(0)
    await expect(line).toHaveCSS('border-top-left-radius', '999px')

    // Second's conversation shows the same line, and none of it is an answer to the person.
    await chat_choose(ipad, 'Second')
    await expect(line).toHaveCount(1)
    await expect(messages(ipad).locator('.chat__answer')).toHaveCount(0)
  })
})

test('an agent of another board of the project is asked there, and nowhere else', async ({
  browser,
}, info) => {
  await board_linked(browser, async ({ root, cli, session, ipad, file, origin }) => {
    const project = String(cli('project-create', '--name', 'Work').project.id)
    expect(cli('session-move', '--session', session, '--project', project).status).toBe('success')
    const renamed = cli('session-rename', '--session', session, '--name', 'Mechanics')
    expect(renamed.status).toBe('success')
    const made = cli('session-create', '--name', 'Board UX', '--project', project)
    const other = String(made.session.id)
    const sorrel = path.join(root, 'sorrel.json')
    const join = ['whiteboard-join', '--session', other, '--label', 'Sorrel', '--out', sorrel]
    expect(cli(...join).code).toBe('joined')
    const loose = String(cli('session-create', '--name', 'Loose').session.id)
    const loner = path.join(root, 'loner.json')
    const alone = ['whiteboard-join', '--session', loose, '--label', 'Loner', '--out', loner]
    expect(cli(...alone).code).toBe('joined')

    // Named by its board, by name: a board in no project reaches nobody.
    const question = 'Which gap did the phone layout settle on?'
    const key = '018f1f2e-7b3c-7a11-8a22-0123456789ac'
    const words = ['--message', question, '--idempotency-key', key]
    const ask = (binding: string, board: string) =>
      cli('whiteboard-ask', '--binding', binding, '--to', 'Sorrel', '--board', board, ...words)
    const asked = ask(file, 'Board UX')
    expect(asked).toMatchObject({ code: 'asked_waiting' })
    const refused = ask(loner, other)
    expect(refused).toMatchObject({ code: 'unknown_board' })

    // Handed to Sorrel, naming who asked and from which board; answered with its own binding.
    const polled = cli('whiteboard-poll', '--binding', sorrel, '--protocol', '4')
    expect(JSON.stringify(polled)).toContain(`"asked_by":"Agent","asked_from":"${session}"`)
    const ack = (state: string, ...rest: string[]) =>
      cli('whiteboard-ack', '--binding', sorrel, '--event', asked.event, '--state', state, ...rest)
    expect(ack('received').code).toBe('acknowledged')

    // The person on Sorrel's board sees it in Sorrel's conversation, naming the asker's board.
    await ipad.goto(`${origin}/s/${other}/draw`)
    await chat_open(ipad)
    const line = messages(ipad).locator('.chat__asked')
    await expect(line).toHaveCount(1)
    await expect(line).toContainText('Agent of Mechanics asked Sorrel')
    await expect(line).toContainText('waiting')
    await ipad.screenshot({ path: info.outputPath('asked-across-waiting.png') })

    expect(ack('updated', '--message', '48 on a phone.').code).toBe('acknowledged')
    const read = cli('whiteboard-ask', '--binding', file, '--event', asked.event, '--board', other)
    expect(read).toMatchObject({ code: 'asked_answered', answer: '48 on a phone.', board: other })
    await expect(line).toContainText('answered')
    await ipad.screenshot({ path: info.outputPath('asked-across-answered.png') })

    // The asker's own board shows none of it.
    await ipad.goto(`${origin}/s/${session}/draw`)
    await chat_open(ipad)
    await expect(messages(ipad).locator('.chat__asked')).toHaveCount(0)
  })
})
