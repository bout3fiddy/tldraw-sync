import { describe, expect, test } from 'bun:test'
import { live_child_jobs } from './agent_jobs'

describe('live_child_jobs', () => {
  test('ignores startup MCP helpers and git fsmonitor while catching background jobs', () => {
    const now_ms = 10_000_000
    const started_ms = now_ms - 3600_000 // engine started 1h ago
    const listed = [
      '40418 40417 01:00:00 claude -p --input-format stream-json',
      '40429 40418 00:59:58 /Users/x/.paper/bin/paper mcp',
      '40430 40418 00:59:55 /usr/local/bin/node /Users/x/custom-server.js',
      '66666 40418 00:30:00 /bin/sh -c exec 3<&0; git fsmonitor--daemon run',
      '66667 66666 00:30:00 /usr/bin/git fsmonitor--daemon run',
      '77777 40418 00:05:00 /bin/sh -c bun run gate',
      '77778 77777 00:05:00 bun src/dev/gate.ts',
      '99999 1 00:02:00 /usr/bin/unrelated',
    ].join('\n')

    const jobs = live_child_jobs(listed, 40418, started_ms, now_ms)
    expect(jobs.sort((a, b) => a - b)).toEqual([77777, 77778])
  })

  test('returns empty when only boot helpers and fsmonitor exist', () => {
    const now_ms = 10_000_000
    const started_ms = now_ms - 3600_000
    const listed = [
      '40418 40417 01:00:00 claude -p',
      '40429 40418 00:59:58 /Users/x/.paper/bin/paper mcp',
      '66666 40418 00:20:00 /bin/sh -c git fsmonitor--daemon run',
    ].join('\n')
    expect(live_child_jobs(listed, 40418, started_ms, now_ms)).toEqual([])
  })

  test('with grace_ms=0 catches non-internal children regardless of 1s ps etime rounding', () => {
    const now_ms = 10_003_100
    const started_ms = 10_000_800
    const listed = [
      '100 1 00:02 claude -p',
      '101 100 00:03 sleep 60',
      '102 100 00:02 /Users/x/.paper/bin/paper mcp',
    ].join('\n')
    expect(live_child_jobs(listed, 100, started_ms, now_ms, 0)).toEqual([101])
  })

  test('ignores Codex internal helpers including late-starting codex-code-mode-host', () => {
    const now_ms = 10_000_000
    const started_ms = now_ms - 600_000
    const listed = [
      '25454 25453 00:10:00 codex app-server',
      '25532 25454 00:09:59 /Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl',
      '25538 25454 00:09:59 npm exec @playwright/mcp@0.0.84',
      '25679 25538 00:09:58 node /x/node_modules/.bin/playwright-mcp',
      '25876 25454 00:09:00 /opt/homebrew/Caskroom/codex/0.167.0/bin/codex-code-mode-host',
    ].join('\n')
    expect(live_child_jobs(listed, 25454, started_ms, now_ms)).toEqual([])
  })
})
