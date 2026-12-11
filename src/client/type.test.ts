// The type system holds (type.css): the font says who is speaking. Only type.css names a
// typeface or a size; every other stylesheet asks for a role and may change only its weight
// to 400, 600 or 700. The serif is kept to what waits on the person, nothing is italic but a
// comment in code, and no label is tracked or set in capitals.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = import.meta.dir
const sheets = readdirSync(dir)
  .filter((name) => name.endsWith('.css') && name !== 'type.css')
  .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }))

const roles = [
  ...['title', 'heading', 'waits', 'agent', 'yours'],
  ...['body', 'label', 'small', 'count', 'code'],
]

// The only places set in the serif: an answer to check and an agent asking first on Home and a
// project's page, an agent's question in the chat and in an ask's sheet, a board's About line.
const waits = new Set([
  ".work__card:is([data-state='check'], [data-state='attention']) .work__title",
  '.chat__question-text',
  '.ask-sheet__question',
  '.home__card-about',
])

type Declaration = { sheet: string; selector: string; property: string; value: string }

// Every declaration of every innermost rule, with its selector.
function declarations(sheet: string, text: string): Declaration[] {
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, '')
  const found: Declaration[] = []
  const open: { selector: string; at: number }[] = []
  let from = 0
  for (const match of bare.matchAll(/[{}]/g)) {
    const at = match.index!
    if (match[0] === '{') {
      open.push({ selector: bare.slice(from, at).trim().replace(/\s+/g, ' '), at: at + 1 })
    } else {
      const rule = open.pop()!
      const body = bare.slice(rule.at, at)
      if (!body.includes('{')) {
        for (const line of body.split(';')) {
          const colon = line.indexOf(':')
          if (colon < 0) continue
          found.push({
            sheet,
            selector: rule.selector.split(';').at(-1)!.trim(),
            property: line.slice(0, colon).trim(),
            value: line.slice(colon + 1).trim().replace(/\s+/g, ' '),
          })
        }
      }
    }
    from = at + 1
  }
  return found
}

const all = sheets.flatMap(({ name, text }) => declarations(name, text))
const where = (each: Declaration) =>
  `${each.sheet} ${each.selector} { ${each.property}: ${each.value} }`

test('only type.css names a typeface or a size: the rest ask for a role', () => {
  const role = new RegExp(`^var\\(--text-(${[...roles, 'code-inline'].join('|')})\\)$`)
  const wrong = all.filter(({ property, value }) => {
    if (property === 'font') return value !== 'inherit' && !role.test(value)
    if (property === 'font-family') return !/^(inherit|var\(--face-(app|agent|mono)\))$/.test(value)
    if (property === 'font-size') return value !== 'inherit'
    return false
  })
  expect(wrong.map(where)).toEqual([])

  for (const { name, text } of sheets) {
    expect(text, name).not.toMatch(/@font-face|@import\s+['"]@fontsource/)
    expect(text, name).not.toMatch(/Figtree|Newsreader|Atkinson|--face-waits/)
  }
})

test('a role changes only its weight, to 400, 600 or 700', () => {
  const wrong = all.filter(
    ({ property, value }) =>
      property === 'font-weight' && !['400', '600', '700', 'inherit'].includes(value),
  )
  expect(wrong.map(where)).toEqual([])
})

test('the serif is kept to what waits on the person', () => {
  const used = all.filter(({ value }) => value.includes('--text-waits'))
  expect(used.filter(({ selector }) => !waits.has(selector)).map(where)).toEqual([])
  expect(new Set(used.map(({ selector }) => selector))).toEqual(waits)
})

test('nothing is italic but a comment in code, and no label is tracked or in capitals', () => {
  // The browser's own italic of em and i is taken away where the faces are set.
  const type = readFileSync(join(dir, 'type.css'), 'utf8')
  expect(type).toMatch(/:where\(em, i,[^)]*\):not\(\.tl-container \*\) \{\s*font-style: normal;/)

  const wrong = all.filter(({ selector, property, value }) => {
    if (property === 'font-style') return value !== 'normal' && selector !== '.chat-code__comment'
    if (property === 'letter-spacing') return !/^(0|normal|-[\d.]+em)$/.test(value)
    if (property === 'text-transform') return value !== 'none'
    if (property.startsWith('font-variant')) return /caps/.test(value)
    return false
  })
  expect(wrong.map(where)).toEqual([])
})

test('every role is one of three weights, in rem, so the reader’s text size scales it', () => {
  const text = readFileSync(join(dir, 'type.css'), 'utf8')
  for (const role of roles) {
    const shape = `--text-${role}: (\\d+) ([\\d.]+rem) / ([\\d.]+rem) var\\(--face-\\w+\\);`
    const found = new RegExp(shape).exec(text)
    expect(found, role).not.toBeNull()
    expect(['400', '600', '700']).toContain(found![1]!)
  }
})
