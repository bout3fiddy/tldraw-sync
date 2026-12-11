// What Settings reads from the Mac and writes to it: the person's words to every agent, how
// each agent asks, where recordings become words, the paired devices, and a code that pairs one
// more. Each write is one small POST from this page; an answer that is not the expected shape
// reads as no answer.

import qrcode from 'qrcode-generator'
import { assert } from '../shared/assert'
import { page_write } from './page_generation'

export type Asks = 'ask' | 'auto' | 'never-ask'
export type Hear = 'here' | 'openai' | 'groq'
export type AgentSet = {
  readonly name: string
  readonly model: string | null
  readonly permissions: Asks
  readonly folder: string
}
export type Settings = {
  readonly prompt: string
  readonly agents: readonly AgentSet[]
  readonly voice: { readonly hear: Hear | null }
  readonly link: string | null
  readonly version: string
}
export type Device = {
  readonly id: string
  readonly name: string
  readonly paired_ms: number
  readonly seen_ms: number
  readonly this: boolean
}
export type PairCode = { readonly code: string; readonly until_ms: number }

export const asks_words: Readonly<Record<Asks, string>> = {
  ask: 'Asks first',
  auto: 'Asks when unsure',
  'never-ask': 'Never asks',
}
export const hear_words: Readonly<Record<Hear, string>> = {
  here: 'This computer',
  openai: 'OpenAI',
  groq: 'Groq',
}
export const prompt_length_max = 8000
export const board_prompt_length_max = 8000
const request_timeout_ms = 15_000
const device_name_unknown = 'Device'

async function read(path: string): Promise<unknown> {
  try {
    const signal = AbortSignal.timeout(request_timeout_ms)
    const response = await fetch(path, { cache: 'no-store', signal })
    return response.ok ? ((await response.json()) as unknown) : null
  } catch {
    return null
  }
}

// The answer's own words when the Mac refuses, so a refused key says why; null when kept.
export async function write(path: string, body: object): Promise<string | null> {
  assert(path.startsWith('/api/'), 'settings are written to this Mac')

  try {
    const signal = AbortSignal.timeout(request_timeout_ms)
    const headers = { 'content-type': 'application/json' }
    const init = { method: 'POST', headers, body: JSON.stringify(body), signal }
    const response = await page_write(path, init)

    if (response.ok) return null

    const said = (await response.json().catch(() => null)) as { message?: unknown } | null
    return typeof said?.message === 'string' ? said.message : 'Not saved.'
  } catch {
    return 'Not saved: the computer did not answer.'
  }
}

export async function settings_read(): Promise<Settings | null> {
  const value = (await read('/api/settings')) as Partial<Settings> | null

  if (value === null || typeof value.prompt !== 'string' || !Array.isArray(value.agents)) {
    return null
  }

  return typeof value.version === 'string' && value.voice ? (value as Settings) : null
}

export async function devices_read(): Promise<readonly Device[] | null> {
  const value = (await read('/api/devices')) as { devices?: unknown } | null
  return Array.isArray(value?.devices) ? (value.devices as Device[]) : null
}

export async function board_prompt_read(session: string): Promise<string | null> {
  const address = `/api/board/prompt?session=${encodeURIComponent(session)}`
  const value = (await read(address)) as { text?: unknown } | null
  return typeof value?.text === 'string' ? value.text : null
}

// `base` is what was read: the Mac refuses the write if an agent has changed the words since.
export const board_prompt_write = (session: string, text: string, base: string) =>
  write(`/api/board/prompt?session=${encodeURIComponent(session)}`, { text, base })

export async function pair_code(): Promise<PairCode | null> {
  try {
    const signal = AbortSignal.timeout(request_timeout_ms)
    const response = await page_write('/api/devices/code', { method: 'POST', signal })
    const value = response.ok ? ((await response.json()) as Partial<PairCode>) : null
    const whole = typeof value?.code === 'string' && typeof value.until_ms === 'number'
    return whole && /^[0-9a-f]{32}$/.test(value.code!) ? (value as PairCode) : null
  } catch {
    return null
  }
}

// The address that pairs the device opening it: the pen's page with the code in its query, at
// the https address this Mac is reached by from anywhere, or else where this page came from.
export function pair_link(link: string | null, code: string): string {
  assert(/^[0-9a-f]{32}$/.test(code), 'a pairing code is 128 bits of hex')
  return `${link ?? window.location.origin}/draw?device=${code}`
}

// Least error correction, as the Mac's own code has: a screen is not torn or smudged.
export function qr_modules(text: string): string[] {
  assert(text.length > 0, 'a code says something')
  const code = qrcode(0, 'L')
  code.addData(text)
  code.make()
  const count = code.getModuleCount()
  const modules: string[] = []

  for (let row = 0; row < count; row += 1) {
    let line = ''

    for (let column = 0; column < count; column += 1) line += code.isDark(row, column) ? '1' : '0'

    modules.push(line)
  }

  assert(modules.length === count && count >= 21, 'a QR code is square, twenty-one wide or more')
  return modules
}

// What kind of thing a device is, by its name: the icon beside it.
export function device_kind(name: string): 'phone' | 'tablet' | 'computer' {
  if (/iphone|phone|android|pixel/i.test(name)) return 'phone'

  return /ipad|tablet/i.test(name) ? 'tablet' : 'computer'
}

// What this device calls itself. An iPad may say it is a Mac, and is told apart by its touch.
export function device_guess(agent = navigator.userAgent, touches = navigator.maxTouchPoints) {
  if (/iPhone/.test(agent)) return 'iPhone'

  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && touches > 1)) return 'iPad'

  if (/Android/.test(agent)) return /Mobile/.test(agent) ? 'Android phone' : 'Android tablet'

  return /Macintosh/.test(agent) ? 'Mac' : 'Computer'
}

// A device paired before devices had names gives itself one, once, when it opens Settings.
export async function device_name_own(devices: readonly Device[]): Promise<boolean> {
  const own = devices.find((device) => device.this)

  if (own === undefined || own.name !== device_name_unknown) return false

  return (await write('/api/devices/name', { name: device_guess() })) === null
}

export const device_forget = (id: string) => write('/api/devices/forget-one', { id })
