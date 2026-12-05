import { expect, test } from 'bun:test'
import { listening_key } from '../shared/board_chat'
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
    const chat = { items: [], changes_count: 1, answers_count: 0, messages: [] }
    const answer = { ...chat, agents: [], listening: [] }

    // The first question is held until it is let go, as one under way when the page returns.
    const ask = ((_session, _since, gone) => {
      asked += 1

      if (asked > 1) return Promise.resolve(answer)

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

// An agent coming or going changes nothing in the conversation, but it is shown, and the board
// is asked again at once, as for news: a going just after a coming is not left unseen.
test('who is connected is shown when only that changes, and asked again at once', async () => {
  await in_sight(async () => {
    const chat = { changes_count: 1, answers_count: 0, messages: [], agents: [] }
    const answers = [
      { ...chat, items: [], listening: [] },
      { ...chat, items: null, listening: ['Agent'] },
      { ...chat, items: null, listening: ['Agent'] },
    ]
    let asked = 0
    const shown: (readonly string[])[] = []
    const heres: (string | undefined)[] = []

    // Then held, as a board holds a reader that has seen everything.
    const ask = ((_session, _since, gone, here) => {
      asked += 1
      heres.push(here)
      const answer = answers.shift()

      if (answer) return Promise.resolve(answer)

      return new Promise((done) => gone.addEventListener('abort', () => done(null)))
    }) as Ask
    const reader = chat_reader('0123456789abcdef', true, (chat) => shown.push(chat.listening), ask)
    reader.run()
    await Bun.sleep(400)

    // The same names again are not news: the next question waits the plain interval.
    expect(shown).toEqual([[], ['Agent']])
    expect(asked).toBe(3)

    // Each question after the first says whom the reader shows connected.
    expect(heres).toEqual([undefined, listening_key([]), listening_key(['Agent'])])
    reader.stop()
  })
})
