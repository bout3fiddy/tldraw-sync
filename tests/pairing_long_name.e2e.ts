// The stage's code for a Mac whose name is nearly as long as a name may be: 62 letters, a
// hosted Mac's. Its code has 41 squares a side where a short name's has 37, each 3.5 pixels of the
// screen, and the journeys' reader (scan, whiteboard_board.ts) lost about half of them: every
// journey that opens its board from the stage's code failed there now and then on such a Mac.
// The codes here are fixed, and without the fix the reader loses some of them on any computer.
//
// Run: bun run build && npx playwright test tests/pairing_long_name.e2e.ts

import { expect, test } from '@playwright/test'
import { pairing_device, pairing_option } from '../src/server/pairing'
import { board_linked, scan } from './whiteboard_board'

test.use({ trace: 'off' })

const name_long = 'iad20-gt1017-383ccbc2-ff79-410e-809a-b41c897cafac-8e3c229f7ae0.local'
const codes_count = 60

test('the code of a Mac with a very long name is read from the stage each time', async ({
  browser,
}) => {
  expect(name_long.split('.')[0]).toHaveLength(62)

  await board_linked(browser, async ({ stage }) => {
    let shown = ''
    let requests = 0

    await stage.route('**/api/pairing?*', async (route) => {
      const code = requests.toString(16).repeat(32).slice(0, 32)
      const port = 49152 + ((requests * 1361) % 16000)
      const pairing = pairing_device(pairing_option(name_long, port, '/draw').url, code)
      requests += 1
      shown = pairing.url
      await route.fulfill({ json: pairing })
    })

    for (let n = 0; n < codes_count; n += 1) {
      const scanned = await scan(stage)
      expect(scanned.href).toBe(shown)
    }

    expect(requests).toBe(codes_count)
  })
})
