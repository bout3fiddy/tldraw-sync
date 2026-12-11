// The buttons hold (buttons.css): every button is a <Button kind>, every size of one comes from
// the 44 a finger needs, and only buttons.css gives a button its size, shape, type or resting
// colour. Another stylesheet places a button, and may colour a state of it, as pressed.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = import.meta.dir
const files = readdirSync(dir)
const sources = files
  .filter((name) => name.endsWith('.tsx') && !name.includes('.test.') && name !== 'button.tsx')
  .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }))
const sheets = files
  .filter((name) => name.endsWith('.css') && name !== 'buttons.css')
  .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }))
const buttons_css = readFileSync(join(dir, 'buttons.css'), 'utf8')

// What a person presses that is not a button to look at, so is left bare: a card or a tile that
// opens whole, a marker on the canvas, and the white stones floating over the drawing, each in
// its own frame.
const apart = new Set([
  // Cards and tiles: the whole card opens.
  'work__open',
  'chat__place',
  'media__tile',
  'pages__item',
  'pages__front',
  'talk-card__fold',
  // A page's name, set as its title, pressed to rename it.
  'pages__rename',
  // Markers: they mark a place on the canvas, not an action.
  'comments__marker',
  'comments__add',
  'agent-marks__marker',
  'scripts__marker',
  // Over the drawing, in a white frame of their own.
  'views__pill',
  'views__button',
  'chat-toggle__button',
  'chat__newest',
  'pages-pill__button',
  'rail-toggle',
  'strip__button',
  // The agent's pill at the head of the chat, a stone of the chat's top row.
  'chat__switch',
  // Never seen: a row's actions, opened by holding the row.
  'visually-hidden',
])

// The tags opened with a name, each with the words of its class, up to the next tag.
function tags(text: string, name: string): { classes: string[]; at: number }[] {
  const found: { classes: string[]; at: number }[] = []
  for (const match of text.matchAll(new RegExp(`<${name}\\b`, 'g'))) {
    const rest = text.slice(match.index! + match[0].length)
    const end = rest.indexOf('<')
    const tag = end < 0 ? rest : rest.slice(0, end)
    const named = /className=(?:"([^"]*)"|\{`([^`]*)`\}|\{([^}]*)\})/.exec(tag)
    const words = named ? (named[1] ?? named[2] ?? named[3] ?? '') : ''
    const classes = words
      .replace(/\$\{[^}]*\}/g, ' ')
      .split(/[\s'"`?:]+/)
      .filter((word) => /^[a-z][\w-]*$/.test(word))
    found.push({ classes, at: match.index! })
  }
  return found
}

const line = (text: string, at: number) => text.slice(0, at).split('\n').length

test('every button is a Button, but a card, a marker or a stone over the drawing', () => {
  const bare = sources.flatMap(({ name, text }) =>
    tags(text, 'button')
      .filter(({ classes }) => !classes.some((name) => apart.has(name)))
      .map(({ classes, at }) => `${name}:${line(text, at)} ${classes.join(' ')}`),
  )
  expect(bare).toEqual([])
})

type Declaration = { sheet: string; selector: string; property: string; value: string }

// Every declaration of every innermost rule, with each of its selectors.
function declarations(sheet: string, text: string): Declaration[] {
  const plain = text.replace(/\/\*[\s\S]*?\*\//g, '')
  const found: Declaration[] = []
  const open: { selector: string; at: number }[] = []
  let from = 0
  for (const match of plain.matchAll(/[{}]/g)) {
    const at = match.index!
    if (match[0] === '{') {
      open.push({ selector: plain.slice(from, at).trim().replace(/\s+/g, ' '), at: at + 1 })
    } else {
      const rule = open.pop()!
      const body = plain.slice(rule.at, at)
      if (!body.includes('{')) {
        const selectors = rule.selector.split(';').at(-1)!.trim()
        for (const selector of split_selectors(selectors)) {
          for (const part of body.split(';')) {
            const colon = part.indexOf(':')
            if (colon < 0) continue
            found.push({
              sheet,
              selector,
              property: part.slice(0, colon).trim(),
              value: part
                .slice(colon + 1)
                .trim()
                .replace(/\s+/g, ' '),
            })
          }
        }
      }
    }
    from = at + 1
  }
  return found
}

// A list of selectors split at its commas, but not at those inside :is() or :not().
function split_selectors(list: string): string[] {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let at = 0; at < list.length; at++) {
    const char = list[at]
    if (char === '(') depth++
    if (char === ')') depth--
    if (char === ',' && depth === 0) {
      parts.push(list.slice(from, at).trim())
      from = at + 1
    }
  }
  parts.push(list.slice(from).trim())
  return parts
}

// The classes given to a Button anywhere in the client.
const button_classes = new Set(
  sources.flatMap(({ text }) =>
    [...tags(text, 'Button'), ...tags(text, 'ButtonLink')].flatMap(({ classes }) => classes),
  ),
)

// The last compound of a selector: what it styles, not where.
function subject(selector: string): string {
  const parts = selector
    .replace(/\([^)]*\)/g, (inner) => inner.replace(/[\s>+~]/g, ''))
    .split(/\s*[\s>+~]\s*/)
  return parts.at(-1)!
}

const shape = new Set([
  ...['height', 'min-height', 'max-height'],
  ...['padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
  ...['padding-inline', 'padding-block', 'border', 'border-radius', 'corner-shape'],
  ...['font', 'font-weight', 'line-height', 'text-decoration', 'box-shadow'],
])
const resting = new Set(['background', 'background-color', 'color'])

test('only buttons.css gives a button its size, shape, type or resting colour', () => {
  const wrong = sheets.flatMap(({ name, text }) =>
    declarations(name, text).filter(({ selector, property, value }) => {
      const styled = subject(selector)
      // A mark drawn on a button, as a tick's ring, or its reach widened, is not the button.
      if (styled.includes('::')) return false
      const classes = [...styled.matchAll(/\.([\w-]+)/g)].map((match) => match[1]!)
      // Any button at all, but the browser's own taken away once, at the root.
      const within = [...selector.matchAll(/\.([\w-]+)/g)].map((match) => match[1]!)
      if (within.some((name) => apart.has(name))) return false
      const any = /^(button|\.button)\b/.test(styled) && selector !== 'button'
      if (!any && !classes.some((name) => button_classes.has(name))) return false
      if (shape.has(property)) return true
      // Width places a row or a pill along its line; it never sizes a control.
      if (/^(min-|max-)?width$/.test(property)) return !/%|auto|fit-content|^0$/.test(value)
      // A state may be coloured where the button is: pressed, open, recording, done.
      const state = /\[|:(?!not\b|is\b|where\b)[a-z-]+/.test(styled.replace(/::[a-z-]+/g, ''))
      return resting.has(property) && !state
    }),
  )
  expect(
    wrong.map((each) => `${each.sheet} ${each.selector} { ${each.property}: ${each.value} }`),
  ).toEqual([])
})

test('every size of a button comes from the control', () => {
  const sizes = declarations('buttons.css', buttons_css).filter(
    ({ selector, property }) =>
      ['width', 'height', 'min-width', 'min-height'].includes(property) &&
      !selector.startsWith('.button__switch'),
  )
  expect(sizes.length).toBeGreaterThan(0)
  const allowed = /^(var\(--(control|disc|stone|mark|row)\)|100%)$/
  const wrong = sizes.filter(({ value }) => !allowed.test(value))
  expect(wrong).toEqual([])
  const root = readFileSync(join(dir, 'styles.css'), 'utf8')
  expect(root).toMatch(/--control: 44px;/)
  expect(root).toMatch(/--disc: calc\(var\(--control\) - 4px\);/)
  expect(root).toMatch(/--stone: calc\(var\(--control\) - 8px\);/)
  expect(root).toMatch(/--mark: calc\(var\(--control\) - 16px\);/)
  expect(root).toMatch(/--row: calc\(var\(--control\) \+ 4px\);/)
})

test('a word is green to do, grey to leave, rose where it cannot be undone; one switch', () => {
  const kinds = ['main', 'action', 'quiet', 'danger', 'pill', 'pill-quiet']
  for (const kind of [...kinds, 'icon', 'disc', 'close', 'send', 'stop', 'stop-edged', 'row']) {
    expect(buttons_css, kind).toContain(`[data-kind='${kind}']`)
  }
  // The last button of a footer was green whatever it did: Delete was the colour of Save.
  const all = sheets.flatMap(({ name, text }) => declarations(name, text))
  const last = all.filter(
    ({ selector, property }) => /button:last-child/.test(selector) && resting.has(property),
  )
  expect(last).toEqual([])
  const switches = all.filter(({ selector }) => /switch__track|settings__switch/.test(selector))
  expect(switches).toEqual([])
})

// A panel ending in words stands 24 from them on every side, as a dialog does: the chat's End
// sheet and an agent's question once stood 16 from their sides and 28 under (2026-12-11).
test('a panel ending in words pads 24 at its sides', () => {
  const panels = ['.rail__confirm', '.chat__sheet', '.chat__question']
  for (const panel of panels) {
    const rule = sheets
      .flatMap(({ text }) => [...text.matchAll(new RegExp(`\\n\\${panel} \\{[^}]*\\}`, 'g'))])
      .map((found) => found[0])
      .find((found) => found.includes('padding:'))
    const padding = rule?.match(/padding: ([^;]+);/)?.[1]?.split(' ')
    expect({ panel, side: padding?.[1] ?? padding?.[0] }).toEqual({ panel, side: '24px' })
  }
})
