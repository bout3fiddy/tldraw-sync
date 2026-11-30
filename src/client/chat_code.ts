// The colours of a fenced code block: keywords, strings, literals and comments, read with a
// small grammar per named language. Never guessed: code with no language, or one not listed
// here, is all ink. One linear pass, no regular expression that can backtrack, and the
// tokens always join back to exactly the code that was written.

import { assert } from '../shared/assert'

// Any valid message is shorter. Longer code is shown as ink, unread.
export const code_length_max = 16_384

export type CodeKind = 'plain' | 'keyword' | 'string' | 'literal' | 'comment'
export type CodeToken = { readonly kind: CodeKind; readonly text: string }

type Grammar = {
  readonly keywords: ReadonlySet<string>
  readonly literals: ReadonlySet<string>
  readonly line_comment: '//' | '#' | null
  readonly block_comment: boolean
  readonly quotes: string

  // Quotes whose strings may run over lines: template literals and raw strings.
  readonly quotes_multiline: string
  readonly triple_quotes: boolean
}

const words = (list: string): ReadonlySet<string> => new Set(list.split(' '))

const javascript: Grammar = {
  keywords: words(
    'abstract as async await break case catch class const continue debugger declare default ' +
      'delete do else enum export extends finally for from function if implements import in ' +
      'infer instanceof interface keyof let namespace new of private protected public ' +
      'readonly return satisfies static super switch this throw try type typeof var void ' +
      'while with yield',
  ),
  literals: words('true false null undefined NaN Infinity'),
  line_comment: '//',
  block_comment: true,
  quotes: '\'"`',
  quotes_multiline: '`',
  triple_quotes: false,
}

const grammars: ReadonlyMap<string, Grammar> = new Map<string, Grammar>([
  ['javascript', javascript],
  [
    'json',
    {
      keywords: words(''),
      literals: words('true false null'),
      line_comment: '//',
      block_comment: true,
      quotes: '"',
      quotes_multiline: '',
      triple_quotes: false,
    },
  ],
  [
    'python',
    {
      keywords: words(
        'and as assert async await break case class continue def del elif else except ' +
          'finally for from global if import in is lambda match nonlocal not or pass raise ' +
          'return try while with yield',
      ),
      literals: words('True False None'),
      line_comment: '#',
      block_comment: false,
      quotes: '\'"',
      quotes_multiline: '',
      triple_quotes: true,
    },
  ],
  [
    'shell',
    {
      keywords: words(
        'case declare do done elif else esac exit export fi for function if in local ' +
          'readonly return select then unset until while',
      ),
      literals: words('true false'),
      line_comment: '#',
      block_comment: false,
      quotes: '\'"',
      quotes_multiline: '\'"',
      triple_quotes: false,
    },
  ],
  [
    'go',
    {
      keywords: words(
        'break case chan const continue default defer else fallthrough for func go goto if ' +
          'import interface map package range return select struct switch type var',
      ),
      literals: words('true false nil iota'),
      line_comment: '//',
      block_comment: true,
      quotes: '"\'`',
      quotes_multiline: '`',
      triple_quotes: false,
    },
  ],
  [
    'rust',
    {
      keywords: words(
        'as async await break const continue crate dyn else enum extern fn for if impl in ' +
          'let loop match mod move mut pub ref return self Self static struct super trait ' +
          'type unsafe use where while',
      ),
      literals: words('true false None'),
      line_comment: '//',
      block_comment: true,
      quotes: '"',
      quotes_multiline: '"',
      triple_quotes: false,
    },
  ],
  [
    'swift',
    {
      keywords: words(
        'actor as associatedtype async await break case catch class continue default defer ' +
          'deinit do else enum extension fallthrough fileprivate for func guard if import in ' +
          'init inout internal is let operator private protocol public repeat rethrows ' +
          'return self Self static struct subscript super switch throw throws try typealias ' +
          'var where while',
      ),
      literals: words('true false nil'),
      line_comment: '//',
      block_comment: true,
      quotes: '"',
      quotes_multiline: '',
      triple_quotes: true,
    },
  ],
])

const aliases: ReadonlyMap<string, string> = new Map(
  (
    'js:javascript jsx:javascript mjs:javascript cjs:javascript ts:javascript ' +
    'tsx:javascript mts:javascript cts:javascript typescript:javascript ' +
    'javascript:javascript jsonc:json json5:json json:json py:python python3:python ' +
    'python:python sh:shell bash:shell zsh:shell shell:shell console:shell ' +
    'shellscript:shell golang:go go:go rs:rust rust:rust swift:swift'
  )
    .split(' ')
    .map((pair) => pair.split(':') as [string, string]),
)

for (const target of aliases.values()) assert(grammars.has(target), 'every alias has a grammar')

// The grammar for a fence's language name, or none: then the code is all ink.
export function code_grammar_known(language: string | null): boolean {
  return language !== null && aliases.has(language.toLowerCase())
}

export function code_tokens(code: string, language: string | null): CodeToken[] {
  const name = language === null ? undefined : aliases.get(language.toLowerCase())
  const grammar = name === undefined ? undefined : grammars.get(name)

  if (code === '') return []

  if (grammar === undefined || code.length > code_length_max) return [{ kind: 'plain', text: code }]

  const tokens: CodeToken[] = []
  let index = 0

  while (index < code.length) {
    const token = token_at(code, index, grammar)
    assert(token.end > index, 'every token has text')
    assert(token.end <= code.length, 'a token ends within the code')
    token_push(tokens, token.kind, code.slice(index, token.end))
    index = token.end
  }

  assert(tokens.length <= code.length, 'at most one token per character')
  return tokens
}

function token_push(tokens: CodeToken[], kind: CodeKind, text: string): void {
  const last = tokens.at(-1)

  if (last !== undefined && last.kind === kind && kind === 'plain') {
    tokens[tokens.length - 1] = { kind, text: last.text + text }
    return
  }

  tokens.push({ kind, text })
}

type Token = { kind: CodeKind; end: number }

const identifier_pattern = /[A-Za-z_$][\w$]*/y
const number_forms = [
  '0[xX][0-9a-fA-F_]+',
  '0[bB][01_]+',
  '0[oO][0-7_]+',
  '\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:[eE][+-]?\\d+)?',
  '\\.\\d[\\d_]*(?:[eE][+-]?\\d+)?',
]
const number_pattern = new RegExp(`(?:${number_forms.join('|')})n?`, 'y')
const identifier_char = /[\w$]/

function token_at(code: string, index: number, grammar: Grammar): Token {
  const char = code[index] ?? ''
  const before = code[index - 1]
  const comment = comment_at(code, index, grammar)

  if (comment !== null) return { kind: 'comment', end: comment }

  if (grammar.triple_quotes && (code.startsWith('"""', index) || code.startsWith("'''", index))) {
    const close = code.indexOf(code.slice(index, index + 3), index + 3)
    return { kind: 'string', end: close === -1 ? code.length : close + 3 }
  }

  if (grammar.quotes.includes(char)) {
    return { kind: 'string', end: string_end(code, index, grammar.quotes_multiline.includes(char)) }
  }

  const word_before = before !== undefined && identifier_char.test(before)

  if (!word_before && /[\d.]/.test(char)) {
    number_pattern.lastIndex = index
    const number = number_pattern.exec(code)

    if (number !== null && !identifier_char.test(code[index + number[0].length] ?? ' ')) {
      return { kind: 'literal', end: index + number[0].length }
    }
  }

  identifier_pattern.lastIndex = index
  const name = word_before ? null : identifier_pattern.exec(code)

  if (name === null) return { kind: 'plain', end: index + 1 }

  return { kind: name_kind(code, index, name[0], grammar), end: index + name[0].length }
}

// A property after a dot is a name, whatever it is called: `Array.from`, `shape.type`.
function name_kind(code: string, index: number, name: string, grammar: Grammar): CodeKind {
  assert(name.length >= 1, 'a name has a character')
  assert(code.startsWith(name, index), 'the name is read where it is')

  if (code[index - 1] === '.' && code[index - 2] !== '.') return 'plain'

  if (grammar.literals.has(name)) return 'literal'

  if (grammar.keywords.has(name)) return 'keyword'

  return 'plain'
}

// The end of a comment starting here, or null. A shell `#` starts a comment only at the
// start of a word, so `$#` and `a#b` stay code.
function comment_at(code: string, index: number, grammar: Grammar): number | null {
  const marker = grammar.line_comment

  if (grammar.block_comment && code.startsWith('/*', index)) {
    const close = code.indexOf('*/', index + 2)
    return close === -1 ? code.length : close + 2
  }

  if (marker === null || !code.startsWith(marker, index)) return null

  if (marker === '#' && index > 0 && !/\s/.test(code[index - 1] ?? '')) return null

  const line_end = code.indexOf('\n', index)
  return line_end === -1 ? code.length : line_end
}

// The end of a string opened here: after its closing quote, or, left open, at the end of its
// line or of the code.
function string_end(code: string, index: number, multiline: boolean): number {
  const quote = code[index]
  assert(quote !== undefined, 'a string opens with a quote')
  let at = index + 1

  while (at < code.length) {
    const char = code[at]

    if (char === '\\') {
      at += 2
      continue
    }

    if (char === quote) return at + 1

    if (char === '\n' && !multiline) return at

    at += 1
  }

  return code.length
}
