// Which bare words in a chat message name something technical: a path, a directory, a file,
// an environment or key name, or a name from code. Conservative by design: a word is a
// reference only when its form says so, so ordinary prose (iPad, and/or, e.g., Node.js,
// JavaScript, 21/11/2026, well-known) stays prose. Pure, and linear in the word.

import { assert } from '../shared/assert'

const reference_length_min = 2
const reference_length_max = 256

const extensions: ReadonlySet<string> = new Set(
  (
    'ts tsx mts cts js jsx mjs cjs json jsonc json5 md mdx css scss sass less html htm ' +
    'py pyi rb go rs swift kt kts java scala c h cc cpp cxx hpp m mm cs fs sh bash zsh fish ' +
    'ps1 yml yaml toml ini cfg conf env lock log txt csv tsv sql db sqlite xml plist svg png ' +
    'jpg jpeg gif webp ico pdf wasm zig lua php pl ex exs erl hs ml vue svelte astro dart ' +
    'gradle tf proto graphql gql patch diff tar tgz gz zip dmg ipa apk xcconfig pbxproj ' +
    'entitlements storyboard xib'
  ).split(' '),
)

const path_segment = /^[\w.@+~*-]+$/
const has_letter = /[A-Za-z]/
const absolute_path = /^(?:~|\.{1,2})?\/[\w.@+*-]/
const file_name = /^[\w@+-][\w.@+-]*\.([A-Za-z0-9]{1,16})$/
const dot_file = /^\.[a-z][\w.-]{1,40}$/
const constant_name = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/
const variable_name = /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/
const snake_name = /^_{0,2}[a-z][a-z0-9]*(?:_[a-z0-9]+)+_{0,2}$/
const camel_name = /^[a-z][a-z0-9]+(?:[A-Z][a-z0-9]+)+$/
const flag_name = /^--[a-z][a-z0-9-]+$/
const member_name = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/
const call_name = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\(([\w$.,:'"/-]*)\)$/

// A product name, not a file: Node.js, Vue.js.
const product_name = /^[A-Z][a-z]+\.js$/

export function reference_test(word: string): boolean {
  if (word.length < reference_length_min || word.length > reference_length_max) return false

  if (word.includes('://') || /\s/.test(word)) return false

  if (word.includes('@') && !word.includes('/')) return false

  // A reference names something: `_()` or `--42` is punctuation and numbers.
  if (!has_letter.test(word)) return false

  return (
    path_test(word) ||
    file_test(word) ||
    constant_name.test(word) ||
    variable_name.test(word) ||
    snake_name.test(word) ||
    camel_name.test(word) ||
    flag_name.test(word) ||
    member_test(word) ||
    call_test(word)
  )
}

// /run/example, ~/notes, ./build, src/timers/, server/main/index.ts. A single slash between
// words (and/or, TCP/IP) is prose; so is a date or a fraction.
function path_test(word: string): boolean {
  if (!word.includes('/') || !has_letter.test(word)) return false

  if (absolute_path.test(word)) {
    return word.split('/').every((segment) => segment === '' || path_segment.test(segment))
  }

  const directory = word.endsWith('/')
  const segments = (directory ? word.slice(0, -1) : word).split('/')
  assert(segments.length >= 1, 'a split has a segment')
  assert(!absolute_path.test(word), 'an absolute path was handled above')

  if (!segments.every((segment) => path_segment.test(segment))) return false

  const last = segments.at(-1) ?? ''

  if (directory) return segments.every((segment) => has_letter.test(segment))

  // Within a path even a one-letter name is a file: src/a.ts.
  if (extension_known(last) !== null) return true

  const marked = segments.some((segment) => /[._-]/.test(segment))
  return segments.length >= 3 && marked
}

// schedule.ts, README.md, .env, .gitignore; not e.g, v1.2, example.com or Node.js.
function file_test(word: string): boolean {
  if (dot_file.test(word)) return !word.includes('..')

  const extension = extension_known(word)

  if (extension === null || product_name.test(word)) return false

  const base = word.slice(0, word.length - extension.length - 1)
  assert(base.length >= 1, 'a file name has a base')

  // a.m., p.m. and U.S. are abbreviations: a short extension needs a longer name.
  if (extension.length <= 2 && base.length < 2) return false

  return !/^\d+$/.test(base)
}

// The extension of a file name, if it is one that files have.
function extension_known(word: string): string | null {
  const extension = file_name.exec(word)?.[1]?.toLowerCase()

  if (extension === undefined || !extensions.has(extension)) return null

  assert(word.toLowerCase().endsWith(`.${extension}`), 'the extension ends the name')
  return extension
}

// timer.endsAt, process.env.NODE_ENV: a dotted name with a part that only code would write.
function member_test(word: string): boolean {
  if (!member_name.test(word)) return false

  return word.split('.').some((part) => code_part(part))
}

// cancelByTag(), alarms.cancelByTag(timer.id); not file(s) or f(x).
function call_test(word: string): boolean {
  const match = call_name.exec(word)

  if (match === null) return false

  const name = match[1] ?? ''
  const args = match[2] ?? ''

  if (args === '') return true

  return name.includes('.') || name.split('.').some((part) => code_part(part))
}

function code_part(part: string): boolean {
  return (
    camel_name.test(part) ||
    snake_name.test(part) ||
    constant_name.test(part) ||
    /^[a-z]+[A-Z]/.test(part)
  )
}
