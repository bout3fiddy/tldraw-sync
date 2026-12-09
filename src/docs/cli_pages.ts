// One page for each command, from the words `--help` prints: its usage as it is, then its prose,
// with the lines the help sets in as blocks of their own.
import { help_commands, help_top, type Command } from '../cli/help'
import { cli_groups, cli_slug } from './nav'

export const html_escape = (words: string) =>
  words.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

// The usage is the first line and every line set in under it.
export function help_parts(help: string): { usage: string; rest: string[] } {
  const lines = help.split('\n')
  let end = 1

  while (end < lines.length && lines[end]!.startsWith(' ')) end += 1

  const usage = lines.slice(0, end).join('\n').replace(/^Usage:[ \n]*/, '')
  return { usage: usage.replace(/^ {7}/gm, ''), rest: lines.slice(end) }
}

// Prose lines are joined into paragraphs, as the help wraps them for a terminal; lines set in
// keep their layout.
function help_blocks(lines: string[]): string {
  const blocks: { set_in: boolean; lines: string[] }[] = []
  let gap = true

  for (const line of lines) {
    if (line.trim() === '') {
      gap = true
      continue
    }

    const set_in = line.startsWith(' ')
    const last = blocks.at(-1)

    if (!gap && last && last.set_in === set_in) last.lines.push(line)
    else blocks.push({ set_in, lines: [line] })

    gap = false
  }

  return blocks.map(help_block).join('\n')
}

function help_block(block: { set_in: boolean; lines: string[] }): string {
  const words = html_escape(block.lines.join('\n'))

  if (block.set_in) return `<pre class="help-code">${words}</pre>`

  return `<p>${words.replaceAll('\n', ' ')}</p>`
}

export function cli_page(command: Command): string {
  const { usage, rest } = help_parts(help_commands[command])
  return `<section class="part"><div>
<h1 class="mono">${command}</h1>
<pre class="usage">${html_escape(usage)}</pre>
${help_blocks(rest)}
<p class="note">The same words as <code>tldraw-sync ${command} --help</code>.</p>
</div></section>`
}

// The first sentence of a command's prose, for the overview's list.
function summary(command: Command): string {
  const { rest } = help_parts(help_commands[command])
  const prose = rest.filter((line) => !line.startsWith(' ')).join(' ').trim()
  const sentence = /^.*?[.:](?= |$)/.exec(prose)?.[0] ?? prose
  return html_escape(sentence.replace(/:$/, '.'))
}

export function cli_overview(): string {
  const lists = Object.entries(cli_groups).map(([name, list]) => {
    const rows = list.map(
      (command) =>
        `<div><dt><a href="${cli_slug(command)}.html"><code>${command}</code></a></dt>` +
        `<dd>${summary(command)}</dd></div>`,
    )
    return `<h2 id="${name.toLowerCase().replaceAll(' ', '-')}">${name}</h2>
<dl class="rows">${rows.join('\n')}</dl>`
  })
  const conventions = help_top.slice(help_top.indexOf('Options: --json'))
  return `<section class="part"><div>
<h1>CLI reference</h1>
<p class="lede">One command, <code>tldraw-sync</code>, runs the board and is how an agent reads
and draws on it. Every command explains itself with <code>--help</code>.</p>
<pre class="usage">tldraw-sync &lt;command&gt; [options]</pre>
<pre class="usage">${html_escape(conventions)}</pre>
${lists.join('\n')}
</div></section>`
}
