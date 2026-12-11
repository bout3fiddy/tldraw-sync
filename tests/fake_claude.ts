// A stand-in for Claude Code over stream-json, for the host's journeys: it speaks the same
// lines the real one does (replay, tool use, a question before acting, interrupt, result) and
// decides what to do from the words it is sent. Flags are ignored but --model.
//
//   "Choose a name"  -> names itself Pip; Ash, when it carries on Pip's chat and has read it
//   "slow:"          -> takes a step that lasts until it is interrupted
//   "ask:"           -> asks before running a command, then runs it or not
//   "Which model?"   -> answers with the model it was started with, or "default"
//   "What were you told?" -> whether it was told the board and given the primer
//   "Which packs?"   -> what this message told it of the board's packs
//   anything else    -> reads a file, then answers with the words
//
//   "busy:"          -> works for a few seconds, hearing its desk meanwhile
//   "Your desk asks" -> tells its desk, in a line that begins "Desk:", and carries on
//
// Started as a desk it replies DRAW to a message with "draw:", asks its thinker for one with
// "consult:" and answers with the thinker's word, and replies PASS to any other; started as
// a drawer it takes a step and answers "Drew: " and the words, after a while with "long:", or
// hands up one with "handup:".
//
// Asked to initialize, it lists models as Claude Code does: its default alias, three it offers,
// a small one for the desk, and an older one kept apart.

import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const say = (line: object) => process.stdout.write(`${JSON.stringify(line)}\n`)
const result = (text: string, subtype = 'success') =>
  say({ type: 'result', subtype, is_error: subtype !== 'success', result: text })
const tool = (name: string, input: object) =>
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } })

let slow = false
let asking: string | null = null
let told_board = false
const system = process.argv[process.argv.indexOf('--append-system-prompt') + 1] ?? ''
const model_at = process.argv.indexOf('--model')
const model = model_at < 0 ? 'default' : process.argv[model_at + 1]
const resume_at = process.argv.indexOf('--resume')
const resumed = resume_at < 0 ? null : (process.argv[resume_at + 1] ?? null)
const session_id = resumed ?? `fake-session-${crypto.randomUUID().slice(0, 8)}`
const models = [
  { value: 'default', resolvedModel: 'fake-opus', displayName: 'Default', description: 'Opus' },
  { value: 'opus', resolvedModel: 'fake-opus', displayName: 'Opus', description: 'For most' },
  { value: 'fable', resolvedModel: 'fake-fable', displayName: 'Fable', description: 'For hard' },
  { value: 'sonnet', resolvedModel: 'fake-sonnet', displayName: 'Sonnet', description: 'Quick' },
  { value: 'haiku', resolvedModel: 'fake-haiku', displayName: 'Haiku', description: 'Quickest' },
  { value: 'fake-opus-1', resolvedModel: 'fake-opus-1', displayName: 'Opus 1', overflow: true },
]
say({ type: 'system', subtype: 'init', model: 'fake', apiKeySource: 'none', session_id })

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line)

  if (message.type === 'control_request' && message.request.subtype === 'initialize') {
    const response = { subtype: 'success', request_id: message.request_id, response: { models } }
    say({ type: 'control_response', response })
    continue
  }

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
  told_board ||= text.includes('The board now, from')

  // A request's words are its second paragraph; what the host tells of the board comes after.
  const words = text.split('\n\n')[1] ?? ''

  if (system.includes('the front desk')) {
    const first = text.split('\n')[0]!
    const word = /^The thinker answers: (.*)$/u.exec(first)?.[1]

    if (word !== undefined) result(`ANSWER: ${word}`)
    else if (first.includes('consult:')) result('ASK: how far along are you?')
    else result(first.includes('draw:') ? 'DRAW' : 'PASS')

    continue
  }

  if (text.startsWith('Your desk asks')) {
    const said = { type: 'text', text: 'Desk: two of three steps are done.' }
    say({ type: 'assistant', message: { content: [said] } })
    continue
  }

  if (system.includes('You are the drawer,')) {
    tool('Bash', { command: 'tldraw-sync whiteboard-edit', description: 'Apply one edit' })
    await Bun.sleep(words.includes('long:') ? 4000 : 300)
    result(words.includes('handup:') ? 'HANDUP: it needs thought.' : `Drew: ${words}`)
    continue
  }

  if (text.includes('Choose a name')) {
    const read = text.includes('a chat there that Pip began') && text.includes('Person: hello')
    result(read ? 'Ash' : 'Pip')
  } else if (words.includes('What were you told?')) {
    const primed = system.includes('whiteboard-edit --binding')
    result(`Told the board: ${told_board ? 'yes' : 'no'}. Primed: ${primed ? 'yes' : 'no'}.`)
  } else if (words.includes('Which packs?')) {
    const changes = [...text.matchAll(/The pack "([a-z-]+)" (?:\S+ )?is switched (on|off)/g)]
    const now = /Packs on for this board now: ([^(]+) \(/.exec(text)?.[1] ?? 'none'
    const changed = changes.map((change) => `${change[1]} ${change[2]}`).join(', ')
    result(`Changed: ${changed || 'nothing'}. On now: ${now}.`)
  } else if (words.includes('Which model?')) {
    result(`I work with ${model}.`)
  } else if (words.includes('resume?')) {
    result(`Resumed: ${resumed ?? 'fresh'} (session ${session_id}).`)
  } else if (words.includes('bg:')) {
    spawn('sleep', ['60'], { stdio: 'ignore' })
    result('Started background job.')
  } else if (words.includes('busy:')) {
    tool('Bash', { command: 'bun run build', description: 'Build it' })
    setTimeout(() => result(`Built: ${words}`), 5000)
  } else if (words.includes('slow:')) {
    slow = true
    tool('Bash', { command: 'sleep 600', description: 'Wait for the slow thing' })
  } else if (words.includes('ask:')) {
    asking = crypto.randomUUID()
    const input = { command: 'bun run test:browser --grep "lanes"', description: 'Run the lanes' }
    const request = { subtype: 'can_use_tool', tool_name: 'Bash', input }
    say({ type: 'control_request', request_id: asking, request })
  } else {
    tool('Read', { file_path: '/repo/notes.md' })
    await Bun.sleep(300)
    result(`You said: ${words}`)
  }
}
