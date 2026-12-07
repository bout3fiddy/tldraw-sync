// Where a board script runs: a worker inside a frame that has no origin of its own. The frame
// is sandboxed, so it has none of the page's storage or address and cannot reach its
// document; its content policy allows no network at all, and the worker inherits it. The
// script itself runs only in the worker, which has no document to navigate and no window to
// open. A loop that never ends holds up the worker and nothing else, and stopping a script
// removes the frame and everything in it.
//
// The frame only relays: the worker and the page speak in the messages `board_script.ts`
// checks, and the page trusts a message only when it comes from the frame it made.
//
// The same harness and program run on the Mac when an agent tries a script before it goes on
// the board (`cli/script_try.ts`), with nothing between them and the Mac.

import { assert } from '../shared/assert'
import { script_request_read, type ScriptRequest } from '../shared/board_script'

// What a script calls. Run in the worker, before the script.
export const harness = `
const handlers = { tap: [], scene: [], drag: [] }
const calls = new Map()
let call_next = 1
const send = (message) => self.postMessage(message)
const board = Object.freeze({
  on(name, handler) {
    const known = handlers[name] && typeof handler === 'function'
    if (!known) throw new Error('board.on: tap, scene or drag')
    handlers[name].push(handler)
  },
  hide: (ids) => send({ kind: 'hide', ids: [].concat(ids) }),
  show: (ids) => send({ kind: 'show', ids: [].concat(ids) }),
  look: (ids, line) => send({ kind: 'look', ids: [].concat(ids), line }),
  grab: (ids) => send({ kind: 'grab', ids: [].concat(ids) }),
  pose: (poses) => send({ kind: 'pose', poses: [].concat(poses) }),
  label: (id, text) => send({ kind: 'label', id, text: text == null ? null : String(text) }),
  choose: (control, value) => send({ kind: 'choose', control, value }),
  tone(tone) {
    const { hz, at, gain, wave } = tone || {}
    send({ kind: 'tone', tone: { hz, at, for: (tone || {}).for, gain, wave } })
  },
  hush: () => send({ kind: 'hush' }),
  end: () => send({ kind: 'end' }),
  edit(edit) {
    const call = call_next++
    send({ kind: 'edit', call, edit })
    return new Promise((resolve) => calls.set(call, resolve))
  },
})
const failed = (error) =>
  send({ kind: 'failed', message: String(error && error.message || error) })
const caught = (done) => {
  if (done && typeof done.then === 'function') done.then(undefined, failed)
}
self.addEventListener('error', (event) => failed(event.message))
self.addEventListener('unhandledrejection', (event) => failed(event.reason))
self.addEventListener('message', (event) => {
  const { kind, call, result, name, detail } = event.data || {}
  if (kind === 'answer' && calls.has(call)) { calls.get(call)(result); calls.delete(call) }
  if (kind === 'event' && handlers[name]) {
    for (const handler of handlers[name]) {
      try { caught(handler(detail)) } catch (error) { failed(error) }
    }
  }
})
`

const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline' blob:",
  'worker-src blob:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

// What the worker runs: the harness, then the script, then word that it is ready to hear.
export function script_program(source: string): string {
  assert(typeof source === 'string', 'a script is text')
  const run = `try {\n${source}\n} catch (error) { failed(error) }`
  return `${harness}\n${run}\nsend({ kind: 'ready' })\n`
}

// The frame's document: it starts the worker on the script and passes messages both ways.
export function sandbox_document(source: string): string {
  const program = script_program(source)

  // Carried as JSON inside a script element: no text of the script can end the element.
  const carried = JSON.stringify(program).replace(/</g, '\\u003c')
  const relay = `
const program = new Blob([${carried}], { type: 'text/javascript' })
const worker = new Worker(URL.createObjectURL(program))
const up = (message) => parent.postMessage(message, '*')
worker.onmessage = (event) => up(event.data)
worker.onerror = (event) => up({ kind: 'failed', message: String(event.message) })
addEventListener('message', (event) => {
  if (event.source === parent) worker.postMessage(event.data)
})
`
  assert(!carried.includes('</'), 'the script cannot close its element')
  return (
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">` +
    `<script>${relay}</script>`
  )
}

export type SandboxEvent =
  | { readonly kind: 'event'; readonly name: 'tap' | 'scene' | 'drag'; readonly detail: unknown }
  | { readonly kind: 'answer'; readonly call: number; readonly result: unknown }

// One running script. `heard` is given each request it makes that the page understands.
export class Sandbox {
  private readonly frame: HTMLIFrameElement
  private readonly listen: (event: MessageEvent) => void
  private stopped = false

  // What the page said before the script was up, told once it is.
  private waiting: SandboxEvent[] | null = []

  constructor(source: string, heard: (request: ScriptRequest) => void) {
    assert(typeof heard === 'function', 'someone hears the script')
    this.frame = document.createElement('iframe')
    this.frame.setAttribute('sandbox', 'allow-scripts')
    this.frame.setAttribute('aria-hidden', 'true')
    this.frame.tabIndex = -1
    this.frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden'
    this.frame.srcdoc = sandbox_document(source)
    this.listen = (event) => {
      if (this.stopped || event.source !== this.frame.contentWindow) return

      if ((event.data as { kind?: unknown } | null)?.kind === 'ready') return this.ready()

      const request = script_request_read(event.data)

      if (request !== null) heard(request)
    }
    window.addEventListener('message', this.listen)
    document.body.append(this.frame)
  }

  tell(event: SandboxEvent): void {
    assert(event.kind === 'event' || event.kind === 'answer', 'the page says two things')

    if (this.stopped) return

    if (this.waiting !== null) {
      // Only the newest scene is worth keeping while the script starts. It keeps the place
      // of the one it replaces: a tap told after a scene is still heard after it.
      const scene = (held: SandboxEvent) => held.kind === 'event' && held.name === 'scene'
      const at = scene(event) ? this.waiting.findIndex(scene) : -1

      if (at < 0) this.waiting.push(event)
      else this.waiting[at] = event

      return
    }

    // The frame has no origin to name. It holds nothing the script may not see.
    this.frame.contentWindow?.postMessage(event, '*')
  }

  private ready(): void {
    const held = this.waiting ?? []
    this.waiting = null
    assert(held.length <= 64 || held.length > 0, 'what waited is told once')

    for (const event of held.slice(-64)) this.tell(event)
  }

  stop(): void {
    this.stopped = true
    window.removeEventListener('message', this.listen)
    this.frame.remove()
    assert(!this.frame.isConnected, 'a stopped script has no frame')
  }
}
