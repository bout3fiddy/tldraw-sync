import { expect, test } from 'bun:test'
import { chat_reader } from './chat_state'

type Ask = NonNullable<Parameters<typeof chat_reader>[3]>

// A page in sight, as far as the reader asks: its document, and its timers.
async function in_sight(run: () => Promise<void>) {
  const page = { document: { hidden: false }, setTimeout, clearTimeout }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: page })

  try {
    await run()
  } finally {
    if (before) Object.defineProperty(globalThis, 'window', before)
    else Reflect.deleteProperty(globalThis, 'window')
  }
}

test('a board with no agent is read, also when its first read is ended to ask again', async () => {
  await in_sight(async () => {
    let asked = 0
    let items_shown = 0
    const chat = { items: [], changes_count: 1, answers_count: 0, messages: [], agents: [] }

    // The first question is held until it is let go, as one under way when the page returns.
    const ask = ((_session, _since, gone) => {
      asked += 1

      if (asked > 1) return Promise.resolve(chat)

      return new Promise((done) => gone.addEventListener('abort', () => done(null)))
    }) as Ask
    const reader = chat_reader('0123456789abcdef', false, () => (items_shown += 1), ask)
    reader.run()
    reader.run()
    reader.run()
    await Bun.sleep(150)
    expect([asked, items_shown]).toEqual([2, 1])

    // And then no more: nobody is there to answer.
    await Bun.sleep(150)
    expect(asked).toBe(2)
    reader.stop()
  })
})
