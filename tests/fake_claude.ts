// A stand-in for Claude Code over stream-json, for the host's journeys: it speaks the same
// lines the real one does (replay, tool use, a question before acting, interrupt, result) and
// decides what to do from the words it is sent. Flags are ignored.
//
//   "Choose a name"  -> names itself Pip; Ash, when it carries on Pip's chat and has read it
//   "slow:"          -> takes a step that lasts until it is interrupted
//   "ask:"           -> asks before running a command, then runs it or not
//   anything else    -> reads a file, then answers with the words

import { createInterface } from 'node:readline'

const say = (line: object) => process.stdout.write(`${JSON.stringify(line)}\n`)
const result = (text: string, subtype = 'success') =>
  say({ type: 'result', subtype, is_error: subtype !== 'success', result: text })
const tool = (name: string, input: object) =>
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } })

let slow = false
let asking: string | null = null
say({ type: 'system', subtype: 'init', model: 'fake', apiKeySource: 'none' })

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line)

  if (message.type === 'control_request' && message.request.subtype === 'interrupt') {
    say({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id } })

    if (slow) {
      slow = false
      result('', 'error_during_execution')
    }

    continue
  }

  if (message.type === 'control_response' && message.response.request_id === asking) {
    asking = null
    const allowed = message.response.response.behavior === 'allow'

    if (allowed) tool('Bash', { command: 'bun run test:browser', description: 'Run the lane tests' })

    await Bun.sleep(300)
    result(allowed ? 'Allowed, and the lane tests pass.' : 'Not run: you said no.')
    continue
  }

  if (message.type !== 'user') continue

  say({ type: 'user', isReplay: true, uuid: message.uuid, message: message.message })
  const text: string = message.message.content[0].text

  if (text.includes('Choose a name')) {
    const read = text.includes('a chat there that Pip began') && text.includes('Person: hello')
    result(read ? 'Ash' : 'Pip')
  } else if (text.includes('slow:')) {
    slow = true
    tool('Bash', { command: 'sleep 600', description: 'Wait for the slow thing' })
  } else if (text.includes('ask:')) {
    asking = crypto.randomUUID()
    const input = { command: 'bun run test:browser --grep "lanes"', description: 'Run the lanes' }
    const request = { subtype: 'can_use_tool', tool_name: 'Bash', input }
    say({ type: 'control_request', request_id: asking, request })
  } else {
    tool('Read', { file_path: '/repo/notes.md' })
    await Bun.sleep(300)
    const words = text.split('\n\n')[1] ?? ''
    result(`You said: ${words}`)
  }
}
