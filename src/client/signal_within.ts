// A signal that ends a request after `ms`, or sooner when `gone` does. It is one controller and
// not `AbortSignal.any`: Playwright's WebKit never ends a fetch by a joined signal, so a question
// whose connection had died was waited for until a reload. Not measured on an iPad, whose
// browsers are WebKit too.

import { assert } from '../shared/assert'

export function signal_within(ms: number, gone: AbortSignal): AbortSignal {
  assert(Number.isFinite(ms) && ms > 0, 'a request is given some time')
  const controller = new AbortController()
  const end = () => controller.abort()

  if (gone.aborted) {
    end()
    return controller.signal
  }

  // The timer ends it in any case, and with it the listening: nothing gathers on `gone`.
  setTimeout(end, ms)
  gone.addEventListener('abort', end, { signal: controller.signal })
  return controller.signal
}
