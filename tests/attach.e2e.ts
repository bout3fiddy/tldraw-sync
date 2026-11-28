import path from 'node:path'
import { expect, test } from '@playwright/test'
import { answers, board_linked, chat_send, mine, protocol } from './whiteboard_board'

// Pairing and private binding material must not enter a Playwright trace.
test.use({ trace: 'off' })

test('a paired iPad stays in its tab and gets a reply from the replacement host', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, cli, bound, root, session }) => {
    const page = ipad.url()
    await chat_send(ipad, 'Interrupted request')
    expect(bound('poll').events).toHaveLength(1)
    await chat_send(ipad, 'Before handoff')
    const select = ['--owner', 'incoming', '--target', session]
    const { revision, displace, recovery } = cli('whiteboard-inspect', ...select)
    const file = path.join(root, 'private', 'incoming.json')
    const args = ['whiteboard-attach', ...select, '--revision', revision, '--out', file,
      '--leave', '~']
    expect(cli(...args).code).toBe('confirmation_required')
    expect(cli(...args, '--displace', displace, '--interrupt', '~').code).toBe('event_in_flight')
    expect(cli(...args, '--displace', displace, '--interrupt', recovery).code).toBe('attached')
    await expect(mine(ipad, 'Interrupted request')).toContainText('Interrupted by handoff')
    await expect(answers(ipad, /.*/)).toHaveCount(0)
    expect(bound('poll').code).toBe('not_authorized')
    await chat_send(ipad, 'After handoff')
    const { events } = cli('whiteboard-poll', '--binding', file, '--protocol', protocol)
    expect(events.map((event: { text: string }) => event.text)).toEqual([
      'Before handoff',
      'After handoff',
    ])
    const ack = ['whiteboard-ack', '--binding', file, '--event', events[0].id]
    expect(cli(...ack, '--state', 'received').code).toBe('acknowledged')
    expect(cli(...ack, '--state', 'updated', '--message', 'Same board.').code).toBe('acknowledged')
    await expect(answers(ipad, 'Same board.')).toHaveCount(1)
    expect(ipad.url() === page).toBe(true)
  })
})
