// Code as a board block paints it: line by line. The tokens of the whole text are cut at each
// new line, so a string or a comment that runs over lines keeps its colour on every one, and
// the lines always join back to exactly the text.

import { block_stored_bytes_max } from '../shared/board_block'
import { code_tokens, type CodeToken } from './chat_code'

// A block is longer than any chat message, and bounded by its record: every block that can
// be stored is coloured whole.
export function code_lines(text: string, language: string | null): CodeToken[][] {
  const lines: CodeToken[][] = [[]]

  for (const token of code_tokens(text, language, block_stored_bytes_max)) {
    const parts = token.text.split('\n')

    for (const [index, part] of parts.entries()) {
      if (index > 0) lines.push([])

      if (part !== '') lines[lines.length - 1]!.push({ kind: token.kind, text: part })
    }
  }

  return lines
}

type RichNode = { type?: unknown; text?: unknown; marks?: unknown; content?: unknown }

// The lines of a text shape that is paragraphs of plain words and nothing else, or null: a
// list, a heading or a bold word is laid out by the canvas in its own way, and is left to it.
export function rich_lines(rich_text: unknown): string[] | null {
  const doc = rich_text as RichNode | null
  const lines: string[] = []

  if (doc === null || typeof doc !== 'object' || !Array.isArray(doc.content)) return null

  for (const paragraph of doc.content as (RichNode | null)[]) {
    if (paragraph?.type !== 'paragraph') return null

    const runs = paragraph.content ?? []

    if (!Array.isArray(runs)) return null

    let line = ''

    for (const run of runs as (RichNode | null)[]) {
      const marked = Array.isArray(run?.marks) && run.marks.length > 0

      if (run?.type !== 'text' || typeof run.text !== 'string' || marked) return null

      line += run.text
    }

    lines.push(line)
  }

  return lines.length === 0 ? null : lines
}
