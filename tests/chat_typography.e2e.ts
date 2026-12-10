// The agent's words as read in the board's chat, on a disposable linked board: a plain answer
// with bare paths, keys and numbered lines, a long Markdown answer with a quote, a hanging
// list, code and a link, and hostile text. At the narrowest drawer with the reader's text at
// 125%, the default drawer, the widest drawer on an iPad in landscape, and the Mac stage, the
// thread never scrolls sideways, code scrolls in its own sheet, every colour keeps its
// contrast, copied words are exactly the words sent, and nothing runs or is fetched.
//
// Run: bun run build && npx playwright test tests/chat_typography.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import {
  action_ms,
  board_linked,
  chat_open,
  chat_send,
  ipad_landscape,
  messages,
  navigation_ms,
  sketch_open,
  step,
  type Cli,
} from './whiteboard_board'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

// What a person types stays exactly as typed; only its technical names stand out.
const slip = 'Why does  server/main/index.ts ring twice?\n**Not bold**, on the iPad.'

const plain = [
  'Open server/main/index.ts; it reads ISSUER_PRIVATE_KEY and listens in /run/example.',
  '1. You start a 40-minute timer on the iPad, e.g. for bread.',
  '2. You lock the screen.',
  '3. You unlock. scheduleRemainingAlarmOnForegroundResume sees no id, so both ring.',
].join('\n')

const code = [
  'await alarms.cancelByTag(timer.id)',
  'await alarms.schedule({ at: timer.endsAt, sound: "chime", repeat: false, tag: timer.id })',
  '  // replaces, never adds',
].join('\n')

const answer = [
  'It rings twice because the old alarm is never cancelled.',
  '',
  '> only happens if I lock the screen mid-bake',
  '',
  'Unlocking runs the resume handler in `src/timers/schedule.ts`.',
  '',
  '## The fix',
  '',
  '```ts',
  code,
  '```',
  '',
  'See the [notification tag reference](https://developer.example/tags).',
].join('\n')

const hostile = [
  '<img src=x onerror="window.__chat_xss = 1">',
  '[open me](javascript:window.__chat_xss=2)',
  '<script>window.__chat_xss = 3</script>',
  '![pixel](https://tracker.example/pixel.png)',
].join('\n\n')

const key = (n: number) => `00000000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`

function say(bound: Cli, n: number, message: string) {
  expect(bound('say', '--idempotency-key', key(n), '--message', message).code).toBe('message_sent')
}

const edge = (page: Page) => page.getByRole('separator', { name: 'Chat width' })

test('answers are set for reading, at every chat width, and stay text', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, bound, origin }) => {
    const elsewhere: string[] = []
    const dialogs: string[] = []

    for (const page of [ipad, stage]) {
      page.on('request', (request) => {
        if (!request.url().startsWith(origin) && !request.url().startsWith('data:')) {
          elsewhere.push(request.url())
        }
      })
      page.on('dialog', async (dialog) => {
        dialogs.push(dialog.message())
        await dialog.dismiss()
      })
    }

    await chat_send(ipad, slip)
    await sketch_open(ipad)
    say(bound, 1, plain)
    say(bound, 2, answer)
    say(bound, 3, hostile)
    await chat_open(ipad)
    await expect(messages(ipad).locator('.chat__answer')).toHaveCount(3)

    await step('default drawer: references, list, lead and code', () => read(ipad, 'default'))
    await step('narrowest drawer at 125% text: code scrolls in its sheet', async () => {
      await ipad.evaluate(() => (document.documentElement.style.fontSize = '125%'))
      await edge(ipad).press('Home')
      await expect(edge(ipad)).toHaveAttribute('aria-valuenow', '320')
      await read(ipad, 'narrow-125')
      await code_keys(ipad)
      await ipad.evaluate(() => (document.documentElement.style.fontSize = ''))
    })
    await step('widest drawer on an iPad in landscape', async () => {
      await ipad.setViewportSize(ipad_landscape)
      await expect(edge(ipad)).toHaveAttribute('aria-valuemax', '720')
      await edge(ipad).press('End')
      await expect(edge(ipad)).toHaveAttribute('aria-valuenow', '720')
      await read(ipad, 'wide')
    })
    await step('the Mac stage reads the same answers', async () => {
      await chat_open(stage)
      await read(stage, 'stage')
    })
    await step('copied words and code are exactly what was sent', () => copies(ipad))
    await step('one press copies the whole of a code block', () => code_copy(ipad))
    await step('hostile text is only text', () => inert(ipad))

    expect(elsewhere).toEqual([])
    expect(dialogs).toEqual([])
  })
})

type Measured = {
  overflow_px: number
  measure_px: number
  answer_px: number
  code_frame_px: number
  code_scroll_px: number
  code_inset_px: { left: number; right: number }
  code_painted_over: string
  clearance_px: number
  lead_px: number
  body_px: number
  root_px: number
  gutter_aligned: boolean
}

async function read(page: Page, name: string) {
  const log = messages(page)
  const typed = log.locator('.chat__mine .chat__words')
  await expect(typed.locator('.chat-text__reference')).toHaveText(['server/main/index.ts'])
  expect(await typed.evaluate((element) => element.textContent)).toBe(slip)
  const first = log.locator('.chat__answer').nth(0)
  const second = log.locator('.chat__answer').nth(1)
  await expect(first.locator('.chat-text__paragraph .chat-text__reference')).toHaveText([
    'server/main/index.ts',
    'ISSUER_PRIVATE_KEY',
    '/run/example',
  ])
  await expect(first.locator('.chat-text__marker')).toHaveText(['1.', '2.', '3.'])
  await expect(first.locator('.chat-text__list .chat-text__reference')).toHaveText(
    'scheduleRemainingAlarmOnForegroundResume',
  )
  await expect(second.locator('.chat-text__paragraph[data-lead="true"]')).toHaveCount(1)
  await expect(second.locator('.chat-text__quote')).toHaveText(/only happens/)
  await expect(second.locator('.chat-text__heading')).toHaveText('The fix')
  await expect(second.locator('.chat-code__keyword').first()).toHaveText('await')
  await expect(second.locator('.chat-text__link')).toHaveAttribute(
    'href',
    'https://developer.example/tags',
  )
  await colours(page)

  const measured = await page.evaluate(measure)
  const shot = test.info().outputPath(`chat-typography-${name}.png`)
  await page.screenshot({ path: shot })

  // The thread never scrolls sideways; code scrolls inside its own sheet when it must.
  expect(measured.overflow_px, name).toBeLessThanOrEqual(0)
  expect(measured.answer_px, name).toBeLessThanOrEqual(measured.measure_px + 1)
  expect(measured.code_frame_px, name).toBeLessThanOrEqual(measured.answer_px + 1)
  expect(measured.code_scroll_px, name).toBeGreaterThan(0)
  // A line longer than the well is cut hard inside it: nothing fades or paints over its edge.
  expect(measured.code_inset_px.left, name).toBeGreaterThanOrEqual(16)
  expect(measured.code_inset_px.right, name).toBeGreaterThanOrEqual(16)
  expect(['none', 'normal'], name).toContain(measured.code_painted_over)
  expect(measured.clearance_px, name).toBeGreaterThanOrEqual(40)
  expect(measured.body_px, name).toBeCloseTo(measured.root_px * 1.0625, 1)
  expect(measured.lead_px, name).toBeCloseTo(measured.root_px * 1.0625, 1)
  expect(measured.gutter_aligned, name).toBe(true)
}

// Runs in the page: the geometry of the thread as rendered, scrolled to its end.
function measure(): Measured {
  const one = (selector: string) => {
    const element = document.querySelector<HTMLElement>(selector)

    if (element === null) throw new Error(`missing ${selector}`)

    return element
  }
  const scroll = one('.chat__scroll')
  scroll.scrollTop = scroll.scrollHeight
  const answers = [...document.querySelectorAll<HTMLElement>('.chat__answer')]
  const long = answers[1]!
  const code = long.querySelector<HTMLElement>('.chat-code__scroll')!
  const body = long.querySelector<HTMLElement>('.chat-text__paragraph[data-lead="false"]')!
  const lead = long.querySelector<HTMLElement>('.chat-text__paragraph[data-lead="true"]')!
  const items = [...document.querySelectorAll<HTMLElement>('.chat-text__item-words')]
  const lefts = items.slice(0, 3).map((item) => Math.round(item.getBoundingClientRect().left))
  const last = [...document.querySelectorAll<HTMLElement>('.chat__log > li')].at(-1)!
  const font_px = (element: Element) => parseFloat(getComputedStyle(element).fontSize)
  return {
    overflow_px: scroll.scrollWidth - scroll.clientWidth,
    measure_px: 31 * font_px(long),
    answer_px: Math.max(...answers.map((answer) => answer.getBoundingClientRect().width)),
    code_frame_px: code.parentElement!.getBoundingClientRect().width,
    code_scroll_px: code.scrollWidth - code.clientWidth,
    code_inset_px: {
      left: code.getBoundingClientRect().left - code.parentElement!.getBoundingClientRect().left,
      right: code.parentElement!.getBoundingClientRect().right - code.getBoundingClientRect().right,
    },
    code_painted_over: getComputedStyle(code.parentElement!, '::after').content,
    clearance_px:
      one('.chat__foot').getBoundingClientRect().top - last.getBoundingClientRect().bottom,
    lead_px: font_px(lead),
    body_px: font_px(body),
    root_px: font_px(document.documentElement),
    gutter_aligned: lefts.length === 3 && new Set(lefts).size === 1,
  }
}

// Each colour as designed, readable against the paper under it.
async function colours(page: Page) {
  const found = await page.evaluate(() => {
    const parse = (colour: string) => (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
    const luminance = (colour: string) => {
      const [r, g, b] = parse(colour).map((value) => {
        const unit = value / 255
        return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    const contrast = (a: string, b: string) => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
      return (high! + 0.05) / (low! + 0.05)
    }
    const style = (selector: string) => getComputedStyle(document.querySelector(selector)!)
    const vellum = style('.chat').backgroundColor
    const sheet = style('.chat-code').backgroundColor
    const pick = (selector: string, ground: string) => {
      const each = style(selector)
      return {
        color: each.color,
        weight: each.fontWeight,
        italic: each.fontStyle === 'italic',
        mono: /mono/i.test(each.fontFamily),
        contrast: Math.round(contrast(each.color, ground) * 10) / 10,
      }
    }
    return {
      families: [
        style('.chat__answer .chat-text__paragraph').fontFamily,
        style('.chat__answer .chat-text__quote').fontFamily,
        style('.chat__answer .chat-text__heading').fontFamily,
      ],
      // In an answer: on the person's own green slip a reference is light, like its words.
      reference: pick('.chat__answer .chat-text__reference', vellum),
      link: pick('.chat-text__link', vellum),
      quote: pick('.chat-text__quote', vellum),
      keyword: pick('.chat-code__keyword', sheet),
      string: pick('.chat-code__string', sheet),
      literal: pick('.chat-code__literal', sheet),
      comment: pick('.chat-code__comment', sheet),
      plain: pick('.chat-code__scroll', sheet),
    }
  })
  expect(found.reference).toMatchObject({ color: 'rgb(142, 47, 31)', weight: '400', mono: true })
  expect(found.link.color).toBe('rgb(148, 106, 30)')
  expect(found.keyword.color).toBe('rgb(154, 42, 94)')
  expect(found.string.color).toBe('rgb(138, 75, 0)')
  expect(found.literal.color).toBe('rgb(11, 90, 156)')
  expect(found.comment).toMatchObject({ color: 'rgb(106, 101, 91)', italic: true })
  expect(found.plain).toMatchObject({ color: 'rgb(38, 35, 30)', mono: true })

  // An answer's words are set in one family, whatever block they are in.
  const [words, ...others] = found.families
  expect(words).toMatch(/^"?Atkinson Hyperlegible Next Variable/)
  expect(others).toEqual(others.map(() => words))
  const { families: _, ...painted } = found

  for (const [name, each] of Object.entries(painted)) {
    expect(each.contrast, name).toBeGreaterThanOrEqual(4.5)
  }
}

// Code that scrolls takes the keyboard: arrows scroll it, and Escape still closes the chat.
async function code_keys(page: Page) {
  const scroller = page.locator('.chat__answer').nth(1).locator('.chat-code__scroll')
  await expect(scroller).toHaveAttribute('tabindex', '0')
  await scroller.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
  await scroller.evaluate((element) => (element.scrollLeft = 0))
}

// What a reader selects and copies is what the agent sent: no break mark, no added space.
async function copies(page: Page) {
  const selected = (selector: string, index: number) =>
    page.evaluate(
      ([selector, index]) => {
        const element = document.querySelectorAll(selector as string)[index as number]!
        const range = document.createRange()
        range.selectNodeContents(element)
        const selection = window.getSelection()!
        selection.removeAllRanges()
        selection.addRange(range)
        const text = selection.toString()
        selection.removeAllRanges()
        return text
      },
      [selector, index] as const,
    )
  const first_line = plain.split('\n')[0]
  expect(await selected('.chat__answer .chat-text__paragraph', 0)).toBe(first_line)
  expect(await selected('.chat-text__list .chat-text__item-words', 2)).toBe(
    plain.split('\n')[3]!.slice(3),
  )
  expect(await selected('.chat-code__scroll', 0)).toBe(code)
}

// In the well, at its top right beside the first line, a full touch target covering none of
// the code: one press puts the code on the clipboard exactly as sent, and ticks. Over plain
// HTTP, with no clipboard API, it is copied as a selection is.
async function code_copy(page: Page) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const held = page.locator('.chat__answer').nth(1).locator('.chat-code')
  const copy = held.locator('.chat-code__copy')
  await expect(copy).toHaveAccessibleName('Copy code')
  const well = (await held.boundingBox())!
  const lines = (await held.locator('.chat-code__scroll').boundingBox())!
  const box = (await copy.boundingBox())!
  const line = await held.locator('.chat-code__scroll').evaluate((element) => {
    const style = getComputedStyle(element)
    return parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2
  })
  expect(box.y).toBeGreaterThanOrEqual(well.y)
  expect(Math.abs(box.y + box.height / 2 - (lines.y + line))).toBeLessThan(1)
  expect(box.x + box.width).toBeLessThanOrEqual(well.x + well.width)
  expect(lines.x + lines.width).toBeLessThanOrEqual(box.x)
  const reach = await copy.evaluate((element) => {
    const shown = element.getBoundingClientRect()
    const [x, y] = [shown.left + shown.width / 2, shown.top + shown.height / 2]
    const touched = (dx: number, dy: number) =>
      document.elementFromPoint(x + dx, y + dy) === element
    return [touched(-21, 0), touched(21, 0), touched(0, -21), touched(0, 21)]
  })
  expect(reach).toEqual([true, true, true, true])

  const pasted = () =>
    page.evaluate(() => (window as { kept_clipboard?: Clipboard }).kept_clipboard!.readText())
  await page.evaluate(() => {
    const kept = window as { kept_clipboard?: Clipboard }
    kept.kept_clipboard = navigator.clipboard
    return navigator.clipboard.writeText('')
  })
  await copy.click()
  await expect(copy).toHaveAccessibleName('Copied')
  expect(await pasted()).toBe(code)
  await expect(copy).toHaveAccessibleName('Copy code')

  await page.evaluate(async () => {
    await navigator.clipboard.writeText('')
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
  })
  await copy.click()
  await expect(copy).toHaveAccessibleName('Copied')
  expect(await pasted()).toBe(code)
  await expect(copy).toBeFocused()
  await page.evaluate(() => Reflect.deleteProperty(navigator, 'clipboard'))
}

async function inert(page: Page) {
  const third = page.locator('.chat__answer').nth(2)
  await expect(third).toContainText('<script>window.__chat_xss = 3</script>')
  await expect(third).toContainText('[open me](javascript:window.__chat_xss=2)')
  await expect(third.locator('img, script, iframe')).toHaveCount(0)
  await expect(third.locator('a')).toHaveCount(1)
  await expect(third.locator('a')).toHaveAttribute('href', 'https://tracker.example/pixel.png')
  await expect(third.locator('a')).toHaveText('pixel')
  await expect(third.locator('a')).toHaveAttribute('rel', 'noopener noreferrer nofollow')
  expect(await page.evaluate(() => (window as { __chat_xss?: number }).__chat_xss)).toBeUndefined()
}
