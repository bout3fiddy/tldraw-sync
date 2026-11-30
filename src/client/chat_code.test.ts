// The colours of code in the chat. Goal: keywords, strings, literals and comments are told
// apart in the languages listed, an unknown language is all ink, and the tokens always join
// back to exactly the code written. Method: the design's examples, edge cases per grammar, and
// seeded random code for every grammar.

import { expect, test } from 'bun:test'
import { code_tokens, type CodeToken } from './chat_code'

const marked = (tokens: readonly CodeToken[]) =>
  tokens.filter((token) => token.kind !== 'plain').map((token) => [token.kind, token.text])

test('the design example: keyword, string, literal, comment, and names in ink', () => {
  const code = [
    'await alarms.cancelByTag(timer.id)',
    'await alarms.schedule({',
    '  sound: "chime",',
    '  repeat: false,',
    '  tag: timer.id,   // replaces, never adds',
    '})',
  ].join('\n')
  const tokens = code_tokens(code, 'ts')
  expect(tokens.map((token) => token.text).join('')).toBe(code)
  expect(marked(tokens)).toEqual([
    ['keyword', 'await'],
    ['keyword', 'await'],
    ['string', '"chime"'],
    ['literal', 'false'],
    ['comment', '// replaces, never adds'],
  ])
})

test('numbers, block comments, templates and properties named like keywords', () => {
  const code = 'if (snooze > 5) return null /* a\nb */ `t${x}\n` 0x1F 1e3 Array.from(a.type) x2'
  expect(marked(code_tokens(code, 'javascript'))).toEqual([
    ['keyword', 'if'],
    ['literal', '5'],
    ['keyword', 'return'],
    ['literal', 'null'],
    ['comment', '/* a\nb */'],
    ['string', '`t${x}\n`'],
    ['literal', '0x1F'],
    ['literal', '1e3'],
  ])
})

test('python and shell comments, triple quotes and escaped quotes', () => {
  expect(marked(code_tokens('def f():\n    """doc\n"""\n    return None  # done', 'py'))).toEqual([
    ['keyword', 'def'],
    ['string', '"""doc\n"""'],
    ['keyword', 'return'],
    ['literal', 'None'],
    ['comment', '# done'],
  ])
  expect(marked(code_tokens('echo "a\\"b" $# a#b # note', 'bash'))).toEqual([
    ['string', '"a\\"b"'],
    ['comment', '# note'],
  ])
})

test('an unknown or missing language is all ink, never guessed', () => {
  const code = 'kitchen  21:54  armed  #42\nif true return "x"'
  expect(code_tokens(code, null)).toEqual([{ kind: 'plain', text: code }])
  expect(code_tokens(code, 'cobol')).toEqual([{ kind: 'plain', text: code }])
  expect(code_tokens('', 'ts')).toEqual([])
})

test('unterminated strings end at their line; comments and blocks at the code end', () => {
  expect(marked(code_tokens('const a = "open\nconst b = 1', 'js'))).toEqual([
    ['keyword', 'const'],
    ['string', '"open'],
    ['keyword', 'const'],
    ['literal', '1'],
  ])
  expect(marked(code_tokens('x /* never closed', 'go'))).toEqual([['comment', '/* never closed']])
  expect(marked(code_tokens('s = "trailing\\', 'py'))).toEqual([['string', '"trailing\\']])
})

function random_of(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

test('seeded code in every grammar joins back to exactly what was written', () => {
  const pieces = [...'abz_$09 \n\t.(){}"\'`\\/#*+-=<>', '//', '/*', '*/', '"""', 'if ', 'None']
  const languages = ['ts', 'json', 'python', 'sh', 'go', 'rust', 'swift', 'unknown']

  for (let seed = 1; seed <= 1000; seed += 1) {
    const random = random_of(seed)
    let code = ''

    for (let index = Math.floor(random() * 120); index > 0; index -= 1) {
      code += pieces[Math.floor(random() * pieces.length)]
    }

    const language = languages[seed % languages.length] ?? null
    const tokens = code_tokens(code, language)
    expect(tokens.map((token) => token.text).join('')).toBe(code)
    expect(tokens.every((token) => token.text.length > 0)).toBe(true)
  }
})
