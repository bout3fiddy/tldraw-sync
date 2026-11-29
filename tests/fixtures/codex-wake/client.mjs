// The test installs an absolute interpreter shebang in a private temporary directory.
// No Codex, account, board or network. Consume exactly the projected resume ABI.
import { writeFileSync } from 'node:fs'

const id = '01234567-89ab-4def-89ab-0123456789ab'
const args = process.argv.slice(2)

if (JSON.stringify(args) !== JSON.stringify(['exec', 'resume', '--json', id, '-'])) process.exit(1)

if (process.cwd() !== '/' || process.env.BOARD_WAKE_CANARY || process.env.HOME) process.exit(2)

const prompt = await Bun.stdin.text()
const item = { type: 'agent_message', text: prompt }
const thread = { type: 'thread.started', thread_id: id }
const turn = { type: 'turn.started' }
const end = { type: 'turn.completed' }
const events = [thread, turn, { type: 'item.completed', item }, end]

switch (prompt) {
  case 'hold':
    writeFileSync(new URL(`./${process.pid}.ready`, import.meta.url), '')
    await Bun.sleep(30_000)
    break
  case 'oversize':

    // Valid JSONL other than its size: a parser alone would accept this reply.
    thread.padding = 'x'.repeat(256 * 1024)
    break
  case 'bad utf8':
    process.stdout.write(Buffer.from([0xff]))
    break
  case 'different thread':
    thread.thread_id = 'different'
    break
  case 'too long':
    item.text = 'x'.repeat(4001)
    break
  case 'blank':
    item.text = ' '
    break
  case 'not final':
    item.phase = 'commentary'
    break
  case 'tool':
    item.type = 'command_execution'
    break
  case 'truncated':
    events.pop()
    break
  case 'failed':
    process.exitCode = 1
    break
  case 'helper':

    // This same-group helper outlives the leader and holds its stdout open.
    Bun.spawn(['/bin/sleep', '30'], { stdout: 'inherit', stderr: 'ignore' }).unref()
    break
  default:
    break
}

process.stderr.write('synthetic private diagnostic\n')
process.stdout.write(events.map((event) => JSON.stringify(event)).join('\n') + '\n')
