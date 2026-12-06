import { expect, test } from '@playwright/test'
import path from 'node:path'
import { board_linked, chat_open, lanes } from './whiteboard_board'

test.use({ trace: 'off' })

// The iPad's keyboard reads a field's hint for what the field is for: an agent named Phone in
// the hint had it offer the person's own phone numbers over the field. No agent's name and no
// board's title is in anything the field says of itself.
test('the message field names no agent, so the keyboard never takes it for a phone field', async ({
  browser,
}, info) => {
  await board_linked(browser, async ({ root, cli, session, ipad }) => {
    const out = path.join(root, 'phone.json')
    const join = ['whiteboard-join', '--session', session, '--label', 'Phone', '--out', out]
    expect(cli(...join).code).toBe('joined')
    await ipad.reload()
    await chat_open(ipad)
    const field = ipad.getByRole('textbox', { name: 'Message to agent' })
    const told = () =>
      field.evaluate((element) => {
        const said = [...element.attributes].map((attribute) => attribute.value)
        const by = element.getAttribute('aria-describedby')
        const describing = by ? (document.getElementById(by)?.textContent ?? '') : ''
        return [...said, describing].join(' ')
      })

    for (const name of ['Agent', 'Phone']) {
      await lanes(ipad).filter({ hasText: name }).click()
      await expect(field).toHaveAttribute('placeholder', 'Message')
      expect(await told()).not.toMatch(/phone|Untitled/i)
    }

    await ipad.screenshot({ path: info.outputPath('phone-lane.png') })
  })
})
