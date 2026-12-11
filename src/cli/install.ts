// `tldraw-sync install`: what this person wants of agents started from a board, written once
// to their own config. An existing file is kept as it is: it is theirs to edit. Then this Mac
// gets a name of its own for https (install_https.ts), and the iPad is paired, at that name.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
  agents_config_path,
  agents_default,
  agents_read,
  permissions_modes,
  type AgentConfig,
  type Permissions,
} from '../server/agents_config'
import { assert } from '../shared/assert'
import { sleep, which } from '../runtime/runtime'
import { data_directory, repo_root } from './board_process'
import { api_request, board_find } from './board_client'
import { machine_headers } from './whiteboard_scope'
import { pairing_device, pairing_terminal } from '../server/pairing'
import { path_draw, path_pairing, path_status } from '../shared/constants'
import { header_board_stage } from '../shared/whiteboard'
import { https_here, https_setup } from './install_https'
import { names_client } from '../server/own_name'
import { permissions_ask, permissions_suggested } from './install_permissions'
import { terminal_open } from './install_terminal'
import {
  key_check,
  key_plain,
  voice_ask,
  voice_config_path,
  voice_quick_here,
  voice_write,
  type Voice,
} from './install_voice'
import { machine_word } from './machine_word'

const say = (line: string) => process.stdout.write(`${line}\n`)

// Which of the agents' programs are on PATH.
const programs_here = () => ({ codex: which('codex') !== null, agy: which('agy') !== null })

export async function install_main(args: string[]): Promise<number> {
  let values

  try {
    values = parseArgs({
      args,
      options: {
        permissions: { type: 'string' },
        folder: { type: 'string' },
        voice: { type: 'string' },
      },
    }).values
  } catch {
    values = { permissions: 'none' }
  }

  const given = (values.permissions ?? null) as Permissions | null

  if (given !== null && !permissions_modes.includes(given)) {
    process.stderr.write(`usage_error: --permissions is one of ${permissions_modes.join(', ')}\n`)
    return 2
  }

  // Where to hear, as the one-line install asked it before anything ran: a service's key comes
  // in the environment, as an argument would show it to every process here.
  const voice_given = voice_from(values.voice, process.env.TLDRAW_SYNC_VOICE_KEY)

  if (voice_given === 'refused') {
    process.stderr.write(
      'usage_error: --voice is here, openai or groq, a service with its key in ' +
        'TLDRAW_SYNC_VOICE_KEY\n',
    )
    return 2
  }

  const folder = values.folder ?? os.homedir()
  const shown = folder.startsWith(os.homedir()) ? `~${folder.slice(os.homedir().length)}` : folder
  const file = agents_config_path()

  const kept = fs.existsSync(file)

  if (!kept) {
    const permissions = given ?? permissions_choose()
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const here = { ...programs_here(), transcriber: transcriber() }
    const text = agents_default(permissions, shown, here)
    fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' })
  }

  const agents = agents_read(file)

  if (!Array.isArray(agents)) {
    process.stderr.write(`agents_config: ${agents.error}\n`)
    return 1
  }

  say(`  ✓ ${agents_line(agents, kept ? file : null)}`)

  for (const agent of agents) {
    const program = agent.start.split(/\s+/u)[0]!
    if (which(program) !== null) continue
    say(`  ! ${agent.name} needs ${program}: ${program_hint(program)}`)
  }

  await voice_install(voice_given)
  await https_install()
  say('')
  return pair_main()
}

// How to get an agent's program that is not here.
function program_hint(program: string): string {
  const name = path.basename(program)
  if (name === 'claude') {
    return 'install Claude Code, then run claude once to sign in:\n' +
      '      curl -fsSL https://claude.ai/install.sh | bash'
  }
  if (name === 'codex') return 'install it with npm i -g @openai/codex, then run codex to sign in'
  if (name === 'agy') {
    return 'install Antigravity CLI, then run agy once to sign in:\n' +
      '      curl -fsSL https://antigravity.google/cli/install.sh | bash'
  }
  return 'it is not on PATH'
}

// The agents a board can start, in one line: who, and how much they do unasked.
export function agents_line(agents: readonly AgentConfig[], kept: string | null): string {
  assert(agents.length > 0, 'install writes at least Claude')
  const names = agents.map((agent) => agent.name)
  const who =
    names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  const ways = [...new Set(agents.map((agent) => permissions_words[agent.permissions]))]
  const kept_words = kept === null ? '' : ' (as set before)'
  return `Agents: ${who}, ${ways.join(' or ')}${kept_words}`
}

const permissions_words: Record<Permissions, string> = {
  auto: 'going ahead past a reviewer',
  ask: 'asking before each step',
  'never-ask': 'never asking',
}

// --voice and its key, as given: none, a choice, or one that cannot be.
export function voice_from(hear: string | undefined, key: string | undefined) {
  if (hear === undefined) return null
  if (hear === 'here') return { hear } satisfies Voice
  if ((hear === 'openai' || hear === 'groq') && key !== undefined && key_plain(key.trim())) {
    return { hear, key: key.trim() } satisfies Voice
  }
  return 'refused' as const
}

// Asked on the person's terminal when there is one; the suggested way when there is not.
function permissions_choose(): Permissions {
  const terminal = terminal_open()

  if (terminal === null) return permissions_suggested

  try {
    return permissions_ask(terminal)
  } finally {
    terminal.close()
  }
}

// Where recordings become words, asked only where hearing them here is slow, and only once.
async function voice_install(given: Voice | null): Promise<void> {
  if (transcriber() === null) return

  const file = voice_config_path()

  if (fs.existsSync(file)) return

  const terminal = given !== null || voice_quick_here() ? null : terminal_open()
  let voice: Voice = given ?? { hear: 'here' }

  if (terminal !== null) {
    try {
      voice = await voice_ask(terminal, key_check)
    } finally {
      terminal.close()
    }
  }

  voice_write(file, voice)
  const by = { here: `on this ${machine_word()}`, openai: 'by OpenAI', groq: 'by Groq' }[voice.hear]
  say(`  ✓ Voice is heard ${by}`)
}

// The name, and the wait for its certificate, against the running board if there is one.
async function https_install(): Promise<void> {
  const directory = data_directory()
  const found = await board_find(directory)
  const port = found.kind === 'running' ? found.status.port : null
  const home = found.kind === 'running' ? found.status.session : null
  const route = home === null ? path_pairing : `${path_pairing}?session=${home}`

  await https_setup({
    directory,
    names: names_client(),
    port,
    serving: (origin) => https_here(origin),
    shown: async () => {
      const answer = await api_request(port!, route, null, { [header_board_stage]: 'browser-qr' })
      const url = answer.kind === 'answer' ? answer.body.url : null
      return typeof url === 'string' ? url : null
    },
    handshake: async () => {
      const answer = await api_request(port!, `${path_status}?server=1`, null)
      // The status answer names the handshake server in a field called door, which older builds
      // also read.
      const handshake = answer.kind === 'answer' ? answer.body.door : null
      return typeof handshake === 'string' ? handshake : null
    },
    wait: sleep,
    say,
  })
}

// Recordings are heard on this computer when it can, with uv to run the ear: on Apple silicon
// with mlx-whisper, on Linux with faster-whisper.
function transcriber(): string | null {
  const program = path.join(repo_root, 'tools', 'hear.py')
  const apple = os.platform() === 'darwin' && os.arch() === 'arm64'

  if ((!apple && os.platform() !== 'linux') || which('uv') === null) return null

  return fs.existsSync(program) ? program : null
}

// `tldraw-sync unpair`: every paired device forgotten, on every network at once. The handshake
// server is told by the running board (relay_client.ts), with nothing for this command to do.
export async function unpair_main(): Promise<number> {
  const found = await board_find(data_directory())

  if (found.kind !== 'running') {
    process.stderr.write('not_running: start the board first: tldraw-sync start\n')
    return 1
  }

  const port = found.status.port
  const answer = await api_request(port, '/api/devices/forget', '{}', machine_headers())

  if (answer.kind !== 'answer' || answer.status !== 200) {
    process.stderr.write('unpair_refused: the board did not forget them; restart it and retry\n')
    return 1
  }

  assert(answer.body.code === 'forgotten', 'the board says it forgot them')
  say('Every device is forgotten. Pair each of yours again: tldraw-sync pair')
  return 0
}

// `tldraw-sync pair`: a one-time code for one of the person's devices, as an address to open
// there. Opened within ten minutes, it lets that device start, end and allow agents.
export async function pair_main(): Promise<number> {
  const found = await board_find(data_directory())

  if (found.kind !== 'running') {
    process.stderr.write('not_running: start the board first: tldraw-sync start\n')
    return 1
  }

  const answer = await api_request(found.status.port, '/api/devices/code', '{}', machine_headers())
  const code = answer.kind === 'answer' && answer.status === 200 ? answer.body.code : null

  if (typeof code !== 'string') {
    process.stderr.write('pair_refused: the board did not give a code; restart it and try again\n')
    return 1
  }

  // The address the Mac's own stage shows first is where the device reaches this Mac; it opens
  // there at Home, on no board, since it is paired with the Mac and not with one board.
  const home = found.status.session
  const shown = await api_request(
    found.status.port,
    home === null ? path_pairing : `${path_pairing}?session=${home}`,
    null,
    { [header_board_stage]: 'browser-qr' },
  )
  // The stage's address carries a code of its own; this one carries the code just asked for.
  const urls = [shown.kind === 'answer' ? shown.body.url : null, found.status.draw_url]
  const reached = urls.find((url): url is string => typeof url === 'string' && URL.canParse(url))!
  const pairing = pairing_device(`${new URL(reached).origin}${path_draw}`, code)
  say('  Scan this with your phone or tablet camera, or open the address on it, within ten')
  say('  minutes. Add the page it opens to the Home Screen and the icon is paired too:')
  say(pairing_terminal(pairing))
  say(`  ${pairing.url}`)
  return 0
}
