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
  type Permissions,
} from '../server/agents_config'
import { data_directory, repo_root } from './board_process'
import { api_request, board_find } from './board_client'
import { machine_headers } from './whiteboard_scope'
import { pairing_device, pairing_terminal } from '../server/pairing'
import { path_pairing } from '../shared/constants'
import { header_board_stage } from '../shared/whiteboard'
import { https_here, https_setup } from './install_https'
import { names_client } from '../server/own_name'
import { permissions_ask, permissions_suggested } from './install_permissions'
import { terminal_open } from './install_terminal'
import {
  key_check,
  voice_ask,
  voice_config_path,
  voice_quick_here,
  voice_write,
  type Voice,
} from './install_voice'
import { machine_word } from './machine_word'

const say = (line: string) => process.stdout.write(`${line}\n`)

export async function install_main(args: string[]): Promise<number> {
  let values

  try {
    values = parseArgs({
      args,
      options: { permissions: { type: 'string' }, folder: { type: 'string' } },
    }).values
  } catch {
    values = { permissions: 'none' }
  }

  const given = (values.permissions ?? null) as Permissions | null

  if (given !== null && !permissions_modes.includes(given)) {
    process.stderr.write(`usage_error: --permissions is one of ${permissions_modes.join(', ')}\n`)
    return 2
  }

  const folder = values.folder ?? os.homedir()
  const shown = folder.startsWith(os.homedir()) ? `~${folder.slice(os.homedir().length)}` : folder
  const file = agents_config_path()

  if (fs.existsSync(file)) {
    say(`Kept ${file}: it is yours to edit.`)
  } else {
    const permissions = given ?? permissions_choose()
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const here = { codex: Bun.which('codex') !== null, transcriber: transcriber() }
    const text = agents_default(permissions, shown, here)
    fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' })
    say(`Wrote ${file}.`)
  }

  const agents = agents_read(file)

  if (!Array.isArray(agents)) {
    process.stderr.write(`agents_config: ${agents.error}\n`)
    return 1
  }

  for (const agent of agents) {
    const program = agent.start.split(/\s+/u)[0]!
    const found = Bun.which(program) !== null
    say(
      `  ${agent.name}: ${agent.start}, ${agent.permissions}, in ${agent.folder}` +
        (found ? '' : `  (no ${program} on PATH)`),
    )
  }

  say('Start one from any board: press Start in its chat.')
  say('')
  await voice_install()
  await https_install()
  say('')
  return pair_main()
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
async function voice_install(): Promise<void> {
  if (transcriber() === null) return

  const file = voice_config_path()

  if (fs.existsSync(file)) {
    say(`Kept ${file}: it is yours to edit.`)
    return
  }

  const terminal = voice_quick_here() ? null : terminal_open()
  let voice: Voice = { hear: 'here' }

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
  say('')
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
    wait: (ms) => Bun.sleep(ms),
    say,
  })
}

// Recordings are heard on this computer when it can, with uv to run the ear: on Apple silicon
// with mlx-whisper, on Linux with faster-whisper.
function transcriber(): string | null {
  const program = path.join(repo_root, 'tools', 'hear.py')
  const apple = os.platform() === 'darwin' && os.arch() === 'arm64'

  if ((!apple && os.platform() !== 'linux') || Bun.which('uv') === null) return null

  return fs.existsSync(program) ? program : null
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

  // The address the Mac's own stage shows first: where the iPad opens its boards.
  const home = found.status.session
  const shown = await api_request(
    found.status.port,
    home === null ? path_pairing : `${path_pairing}?session=${home}`,
    null,
    { [header_board_stage]: 'browser-qr' },
  )
  const urls = [shown.kind === 'answer' ? shown.body.url : null, found.status.draw_url]
  const draw = urls.find(
    (url): url is string => typeof url === 'string' && /^https?:\/\//.test(url),
  )!
  const pairing = pairing_device(draw, code)
  say('Scan this with your phone or iPad camera, or open the address on it, within ten minutes.')
  say('Add the page it opens to the Home Screen and the icon is paired too:')
  say('')
  say(pairing_terminal(pairing))
  say(pairing.url)
  return 0
}
