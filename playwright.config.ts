// Browser journeys against the real board, with the pinned Playwright and host-installed
// Chromium and WebKit (`bun run test:browser` builds first). Each spec starts and restarts its own board on
// a temporary data directory, so there is no shared web server here. The diagram journey saves
// its screenshots with the test results, for review of the rendered layout.
//
// Specs are named `*.e2e.ts` so that `bun test`, which also collects `*.spec.ts`, never runs
// them.

import { defineConfig } from '@playwright/test'
import os from 'node:os'
import path from 'node:path'

// This Mac's own licence key never enters a test board: a test board carries ours, as a new
// install's does.
delete process.env.TLDRAW_LICENSE_KEY
delete process.env.TLDRAW_LICENSE

// Nor does this Mac's own setup: a test board offers to start only the agents its test sets up.
process.env.XDG_CONFIG_HOME = path.join(os.tmpdir(), 'tldraw-sync-e2e-no-config')

const webkit_journeys = [
  '**/direct.e2e.ts',
  '**/picture.e2e.ts',
  '**/picture_copies.e2e.ts',
  '**/webkit_board.e2e.ts',
  '**/board_script.e2e.ts',
  '**/board_pose.e2e.ts',
  '**/hung_reconnect.e2e.ts',
  '**/agent_presence.e2e.ts',
  '**/site.e2e.ts',
  '**/agent_ask.e2e.ts',
  '**/agent_host.e2e.ts',
  '**/field_hint.e2e.ts',
  '**/projects_nested.e2e.ts',
  '**/chat_latency.e2e.ts',
  '**/chat_video.e2e.ts',
  '**/chat_return.e2e.ts',
  '**/canvas_video.e2e.ts',
  '**/motion.e2e.ts',
  '**/render.e2e.ts',
  '**/phone.e2e.ts',
  '**/tray_steering.e2e.ts',
  '**/phone_agents.e2e.ts',
  '**/home_settings.e2e.ts',
  '**/packs.e2e.ts',
  '**/home_road.e2e.ts',
  '**/home_work.e2e.ts',
  '**/pairing_long_name.e2e.ts',
  '**/multiplayer.e2e.ts',
]

export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.e2e.ts',
  // One run at a time on a shared computer: see tests/browser_queue.ts.
  globalSetup: './tests/browser_queue.ts',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',

      // A make-believe microphone, granted without a prompt, for the voice journey.
      use: {
        browserName: 'chromium',
        launchOptions: {
          args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
        },
      },
    },

    // The iPad runs WebKit, whose canvas encoder, picker and clipboard are its own. The
    // journeys that never need Chromium's pen input also run there.
    { name: 'webkit', use: { browserName: 'webkit' }, testMatch: webkit_journeys },
  ],
})
