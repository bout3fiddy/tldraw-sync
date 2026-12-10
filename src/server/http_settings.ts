// The Settings routes, for the person's own devices: their words to every agent (prompt.md), how
// each agent asks (agents.toml), where recordings become words (voice.toml), and a board's own
// AGENTS.md. Bodies are untrusted JSON, bounded like every other body; text is refused, never
// corrected, when it is not plain. A key is checked with its service before it is kept, and is
// never read back: no answer here holds one.

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import package_json from '../../package.json'
import {
  agents_chars_max,
  folder_name,
  folder_find,
  text_write,
} from '../cli/board_context'
import {
  key_check,
  key_plain,
  voice_config_path,
  voice_text,
  type Hear,
  type KeyCheck,
  type Voice,
} from '../cli/install_voice'
import { toml_parse } from '../runtime/runtime'
import { assert, AssertionError } from '../shared/assert'
import { about_of } from '../shared/board_about'
import { board_id_pattern } from '../shared/board_session'
import { board_sessions_count_max } from '../shared/constants'
import {
  agents_config_path,
  agents_max,
  agents_permissions_save,
  agents_read,
  permissions_modes,
  prompt_chars_max,
  prompt_config_path,
  prompt_read,
} from './agents_config'
import type { BoardRegistry } from './board_registry'
import { body_discard, body_read, json_error, lookup_error } from './http_body'
import { json_no_store } from './http_sessions'

const path_settings = '/api/settings'
const path_prompt = '/api/settings/prompt'
const path_agent = '/api/settings/agent'
const path_voice = '/api/settings/voice'
const path_board_prompt = '/api/board/prompt'
const paths_setting = [path_prompt, path_agent, path_voice]
export const settings_paths = [path_settings, ...paths_setting, path_board_prompt]

// 8000 characters, each at most six bytes as JSON writes it, and the braces around them.
export const settings_request_size_bytes_max = 64 * 1024
const hears: readonly Hear[] = ['here', 'openai', 'groq']

// Any control character but the newline and the tab, half of a pair, and the marks that turn
// text about or hide it from the eye (an agent would still read them): not a person's words.
const unplain_pattern =
  /[\0-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}\p{Cs}]/u

// Where the boards' folders are, and how a key is checked with its service. A board under test
// is given neither, and serves no settings, so a test never writes into the person's own folders.
type Served = { readonly home: string; readonly check: KeyCheck }

let served: Served | null = null

export function settings_serve(home: string | null, check: KeyCheck = key_check): void {
  assert(home === null || path.isAbsolute(home), 'the folders are in a definite place')
  served = home === null ? null : { home, check }
  assert((served === null) === (home === null), 'settings are served where there is a home')
}

// What each of these boards says it is about, in the line of its AGENTS.md kept for that: read
// as the board's words always are, as a plain file only. None where no folders are served.
export function boards_about(ids: readonly string[]): ReadonlyMap<string, string> {
  const about = new Map<string, string>()
  assert(ids.length <= board_sessions_count_max, 'the boards asked of are the listed ones')

  if (served === null) return about

  for (const id of ids) {
    const folder = folder_find(served.home, id)
    const words = folder === null ? null : words_whole(path.join(folder, 'AGENTS.md'))

    if (words !== null && words !== '') about.set(id, about_of(words))
  }

  assert(about.size <= ids.length, 'only boards asked of are told of')
  return about
}

// What the routes need of the server: its boards, and the https address this Mac is reached at
// from elsewhere, the handshake server's first, as the QR picks it.
export type SettingsOptions = {
  readonly registry: BoardRegistry
  readonly handshake_origin?: () => string | null
  readonly own_origin?: () => string | null

  // Whether the asker may change a setting, and whether a secret sent now is heard by no one
  // else (http.ts says who and where).
  readonly writer: boolean
  readonly unheard: boolean

  // The asker, as the log names it: a change to what agents are told or may do is written down.
  readonly who: string
  readonly on_fatal: (error: AssertionError) => void
}

export function settings_route(request: Request, url: URL, options: SettingsOptions) {
  assert(settings_paths.includes(url.pathname), 'only the settings routes come here')
  const link = options.handshake_origin?.() ?? options.own_origin?.() ?? null
  assert(link === null || link.startsWith('https://'), 'a link from elsewhere is https')
  return settings_answer(request, url, options, link).catch((error) => {
    if (error instanceof AssertionError) options.on_fatal(error)

    return json_error(503, 'storage_failure', 'The setting was not kept. Check storage and retry.')
  })
}

async function settings_answer(
  request: Request,
  url: URL,
  options: SettingsOptions,
  link: string | null,
): Promise<Response> {
  const { registry, writer, unheard } = options
  assert(settings_paths.includes(url.pathname), 'only the settings routes come here')
  assert(link === null || link.length > 0, 'a link is an address or none')
  const posted = request.method === 'POST'

  if (served === null || (!posted && request.method !== 'GET')) {
    await body_discard(request)
    return served === null
      ? json_error(503, 'settings_unserved', 'This board serves no settings.')
      : json_error(405, 'method_not_allowed', 'Use GET to read settings, and POST to change one.')
  }

  if (posted && !writer) {
    await body_discard(request)
    return json_error(403, 'unpaired', 'Only a paired device changes a setting.')
  }

  try {
    if (url.pathname === path_board_prompt) {
      const kept = await board_prompt_route(request, url, registry, served.home)

      if (posted && kept.ok) console.error(`settings: a board's prompt changed by ${options.who}`)

      return kept
    }

    if (url.pathname === path_settings) {
      if (posted) await body_discard(request)

      return posted
        ? json_error(405, 'method_not_allowed', 'Change one setting at its own address.')
        : settings_response(link)
    }

    if (!posted) return json_error(405, 'method_not_allowed', 'Use POST to change a setting.')

    const kept = await setting_post(request, url.pathname, served.check, unheard)

    const what = url.pathname.slice(path_settings.length + 1)

    if (kept.ok) console.error(`settings: ${what} changed by ${options.who}`)

    return kept
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return json_error(503, 'storage_failure', 'The setting was not kept. Check storage and retry.')
  }
}

function settings_response(link: string | null): Response {
  const read = agents_read()
  const agents = (Array.isArray(read) ? read : []).map((agent) => ({
    name: agent.name,
    model: agent.model ?? null,
    permissions: agent.permissions,
    folder: agent.folder,
  }))
  const prompt = prompt_read() ?? ''
  assert(agents.length <= agents_max, 'the agents set up are few')
  assert(prompt.length <= prompt_chars_max, 'a prompt shown is bounded')
  assert(typeof package_json.version === 'string', 'a build has a version')
  return json_no_store({
    prompt,
    agents,
    voice: { hear: voice_hear_read() },
    link,
    version: package_json.version,
  })
}

// Where recordings become words, as voice.toml says. Only that: its key stays in the file.
function voice_hear_read(file = voice_config_path()): Hear | null {
  assert(path.isAbsolute(file), 'the voice file is read from a definite place')
  let hear: unknown

  try {
    hear = toml_parse(fs.readFileSync(file, 'utf8')).hear
  } catch {
    return null
  }

  const found = hears.find((known) => known === hear) ?? null
  assert(found === null || hears.includes(found), 'a known place to hear')
  return found
}

async function setting_post(
  request: Request,
  pathname: string,
  check: KeyCheck,
  unheard: boolean,
) {
  assert(pathname !== path_settings && pathname !== path_board_prompt, 'one setting is posted')
  const body = await body_read(request, settings_request_size_bytes_max)

  if (!body.ok) return body.response

  const value = object_read(body.value)

  if (value === null) return json_error(400, 'invalid_body', 'Send a JSON object.')

  if (pathname === path_prompt) return prompt_keep(value)

  if (pathname === path_agent) return agent_keep(value)

  assert(pathname === path_voice, 'every setting posted is handled')
  return voice_keep(value, check, unheard)
}

// Why words are not kept as they are, or null when they are plain and short enough.
function text_refusal(text: unknown, chars_max: number): Response | null {
  assert(chars_max > 0 && chars_max <= settings_request_size_bytes_max, 'text is bounded')

  if (typeof text !== 'string') return json_error(400, 'invalid_text', 'Send text, the words.')

  if (text.length > chars_max) {
    return json_error(413, 'text_too_long', `Send at most ${chars_max} characters.`)
  }

  if (unplain_pattern.test(text)) {
    return json_error(400, 'text_not_plain', 'Send plain text: no control characters.')
  }

  assert(text.length <= chars_max, 'kept text is within its limit')
  return null
}

// `{"text": "..."}`: the person's words to every agent, from each agent's next start. No words
// is no file.
function prompt_keep(value: Record<string, unknown>): Response {
  const refusal = text_refusal(value.text, prompt_chars_max)

  if (refusal !== null) return refusal

  const text = value.text as string
  const file = prompt_config_path()
  assert(path.isAbsolute(file), 'the prompt is kept in a definite place')

  if (text.trim() === '') {
    fs.rmSync(file, { force: true })
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    text_write(file, text)
  }

  assert((prompt_read(file) ?? '') === text.trim(), 'the prompt reads back')
  return json_no_store({ status: 'success', code: 'prompt_kept' })
}

// `{"name": "...", "permissions": "ask"}`: how that agent asks, from its next start.
function agent_keep(value: Record<string, unknown>): Response {
  const { name, permissions } = value
  const mode = permissions_modes.find((known) => known === permissions)

  if (typeof name !== 'string' || mode === undefined) {
    const modes = permissions_modes.join(', ')
    return json_error(400, 'invalid_agent', `Send name, and permissions: one of ${modes}.`)
  }

  const agents = agents_read()

  if (!Array.isArray(agents)) return json_error(409, 'agents_unread', agents_sentence(agents))

  if (!agents.some((agent) => agent.name === name)) {
    return json_error(404, 'unknown_agent', 'No agent has that name. Read the settings.')
  }

  if (!agents_permissions_save(name, mode)) {
    const message = `Change permissions in ${agents_config_path()}: it is not laid out as expected.`
    return json_error(409, 'agent_not_kept', message)
  }

  const kept = agents_read()
  assert(Array.isArray(kept), 'the agents file still reads')
  assert(kept.find((agent) => agent.name === name)?.permissions === mode, 'it asks as chosen')
  return json_no_store({ status: 'success', code: 'agent_kept' })
}

const agents_sentence = (problem: { error: string }) =>
  problem.error.endsWith('.') ? problem.error : `${problem.error}.`

// `{"hear": "here"}`, or `{"hear": "openai", "key": "..."}`: a service's key is asked of the
// service first, as install asks it, and the file is left as it was when the service refuses.
async function voice_keep(
  value: Record<string, unknown>,
  check: KeyCheck,
  unheard: boolean,
): Promise<Response> {
  const hear = hears.find((known) => known === value.hear)

  if (hear === undefined) return json_error(400, 'invalid_hear', 'Send hear: here, openai or groq.')

  if (hear === 'here') return voice_kept({ hear }, true)

  // Over plain http anyone on the network reads the key as it passes.
  if (!unheard) {
    const message = 'Send a key over https only: open the board by its https address.'
    return json_error(400, 'key_in_clear', message)
  }

  const key = value.key

  if (typeof key !== 'string' || !key_plain(key)) {
    const message = 'That is not a key: one line of letters, digits, - and _.'
    return json_error(400, 'invalid_key', message)
  }

  const taken = await check(hear, key)

  if (taken === false) return json_error(403, 'key_refused', 'The service refused that key.')

  // A service that did not answer is not a refusal: the key is kept unchecked, as install keeps it.
  assert(taken === true || taken === null, 'the service took the key, or did not answer')
  return voice_kept({ hear, key }, taken === true)
}

// Written whole beside the old file, then moved over it, readable only by this person.
function voice_kept(voice: Voice, checked: boolean): Response {
  const file = voice_config_path()
  assert(path.isAbsolute(file), 'the voice file is kept in a definite place')
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  text_write(file, voice_text(voice))
  assert(voice_hear_read(file) === voice.hear, 'the voice file reads back')
  return json_no_store({ status: 'success', code: 'voice_kept', checked })
}

// A board's AGENTS.md, read from its folder and written there. The folder is made when an agent
// first joins the board, or here, the same way, when the person writes before one has.
async function board_prompt_route(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  home: string,
): Promise<Response> {
  assert(path.isAbsolute(home), 'the folders are in a definite place')
  const posted = request.method === 'POST'
  const body = posted ? await body_read(request, settings_request_size_bytes_max) : null

  if (body !== null && !body.ok) return body.response

  const id = url.searchParams.get('session')

  if (id === null || !board_id_pattern.test(id)) {
    return json_error(400, 'malformed_session', 'Name the board with a session id.')
  }

  const session = registry.find(id)

  if (session === null) return lookup_error({ kind: 'not_found' })

  if (body === null) {
    const folder = folder_find(home, id)
    const stands = folder === null ? '' : words_whole(path.join(folder, 'AGENTS.md'))
    return stands === null
      ? words_unplain()
      : json_no_store({ text: stands.slice(0, agents_chars_max).trim() })
  }

  const { text, base } = object_read(body.value) ?? {}
  const refusal = text_refusal(text, agents_chars_max)

  if (refusal !== null) return refusal

  return board_prompt_keep(home, id, session.name, text as string, base)
}

// The board's folder is its agents' to write in, so the words are read and written as a plain
// file and nothing else: never through a link, nor from a pipe put in their place, which would
// hold the whole board waiting. Null when what is there is no plain file. More than is read is
// marked by a length past the limit.
const words_bytes_max = 4 * agents_chars_max

function words_whole(file: string): string | null {
  assert(path.isAbsolute(file), 'the words are read from a definite place')
  assert(path.basename(file) === 'AGENTS.md', "the words are the board's own")
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  let fd: number

  try {
    fd = fs.openSync(file, flags)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? '' : null
  }

  try {
    const stat = fs.fstatSync(fd)

    if (!stat.isFile()) return null

    const bytes = Buffer.alloc(Math.min(stat.size, words_bytes_max))
    const count = fs.readSync(fd, bytes, 0, bytes.length, 0)
    const text = bytes.subarray(0, count).toString('utf8').trim()
    return stat.size > words_bytes_max ? text.padEnd(agents_chars_max + 1) : text
  } finally {
    fs.closeSync(fd)
  }
}

// Written beside the file under a name no one can foresee, which must not be there yet, then
// moved over it: a link laid where the words pass would otherwise lead them elsewhere.
function words_write(file: string, text: string): void {
  assert(path.basename(file) === 'AGENTS.md', "the words are the board's own")
  assert(text.length <= agents_chars_max, 'the words kept are within their limit')
  const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`
  fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' })
  fs.renameSync(temporary, file)
}

const words_unplain = () =>
  json_error(409, 'board_prompt_unplain', "This board's AGENTS.md is not a plain file.")

// The words are the agents' too: they add to them while the person has them open. So a write
// says what it read (`base`), and is refused when the file is no longer that; and a file longer
// than a page here shows is never written from here, since it would be cut short.
function board_prompt_keep(
  home: string,
  id: string,
  name: string | null,
  text: string,
  base: unknown,
): Response {
  assert(board_id_pattern.test(id), 'a board is named by its id')
  assert(text.length <= agents_chars_max, 'the words kept are within their limit')
  const found = folder_find(home, id)
  const stands = found === null ? '' : words_whole(path.join(found, 'AGENTS.md'))

  if (stands === null) return words_unplain()

  if (stands.length > agents_chars_max) {
    const message = 'These words are too long to change here. Edit AGENTS.md on the Mac.'
    return json_error(409, 'board_prompt_long', message)
  }

  if (typeof base === 'string' && base.trim() !== stands) {
    const message = 'An agent changed these words meanwhile. Open them again.'
    return json_error(409, 'board_prompt_changed', message)
  }

  // No agent has come to the board yet: the folder holds these words alone, and its first agent
  // makes the rest of it, and links its code, as for a new board (folder_ensure).
  // The folder is found again once made: the disk may not spell a name as it was given.
  if (found === null) {
    const made = path.join(home, 'boards', folder_name(name, id))
    fs.mkdirSync(made, { recursive: true, mode: 0o700 })
  }

  const folder = folder_find(home, id)

  if (folder === null) return json_error(503, 'storage_failure', 'The words were not kept.')

  words_write(path.join(folder, 'AGENTS.md'), text)
  return json_no_store({ status: 'success', code: 'board_prompt_kept' })
}

function object_read(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null

  assert(typeof value === 'object', 'a read body is an object')
  assert(!Array.isArray(value), 'a read body is not a list')
  return value as Record<string, unknown>
}
