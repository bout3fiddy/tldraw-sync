// One page for each command, from the words `--help` prints: its usage as it is, then its prose,
// with the lines the help sets in as blocks of their own.
import { help_commands, help_top, type Command } from '../cli/help'
import { cli_groups, cli_slug } from './nav'

export const html_escape = (words: string) =>
  words.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const copy_icon = `<svg class="code__glyph" viewBox="0 0 24 24" aria-hidden="true">
<rect x="8" y="8" width="12" height="12" rx="3"/>
<path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
<svg class="code__done" viewBox="0 0 24 24" aria-hidden="true">
<path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`

// Code as the chat shows it: a bone well with its copy on a small white stone at the first line,
// and what the code is for named above it. `pre` is already escaped and marked.
export function code_panel(title: string, pre: string, wrap = false): string {
  return `<figure class="code${wrap ? ' wrap' : ''}"><figcaption>${title}</figcaption>` +
    `<div class="code__well"><pre>${pre}</pre>` +
    `<button class="code__copy" type="button" aria-label="Copy">${copy_icon}</button>` +
    `</div></figure>`
}

// A --flag in escaped words, set apart so a reader finds it. A flag has letters and hyphens only,
// and never follows a letter, so "a--b" and a URL's "--" are left alone.
const flag_pattern = /(?<![\w-])--[a-z][a-z-]*/g
const flags_marked = (words: string) =>
  words.replace(flag_pattern, (flag) => `<span class="flag">${flag}</span>`)

// The guide a command is explained in, where there is one.
const guides: Partial<Record<Command, [string, string]>> = {
  'whiteboard-take': ['sketch-and-talk.html', 'Talk while you sketch'],
  'whiteboard-show': ['code-references.html', 'Code references'],
  'whiteboard-say': ['code-references.html', 'Code references'],
  'whiteboard-ack': ['your-own-agent.html', 'Connect your own agent'],
  'whiteboard-join': ['your-own-agent.html', 'Connect your own agent'],
  'whiteboard-listen': ['your-own-agent.html', 'Connect your own agent'],
  'whiteboard-ask': ['several-agents.html', 'Several agents'],
  'whiteboard-draw': ['architecture-agents.html#drawer', 'Agents and the host'],
  'whiteboard-map': ['architecture-agents.html#map', 'Agents and the host'],
  'whiteboard-edit': ['interactive.html', 'Interactive drawings'],
  'script-try': ['interactive.html', 'Interactive drawings'],
  'whiteboard-voice': ['voice.html', 'Voice'],
  'whiteboard-video': ['chat.html', 'Chat, pictures and video'],
  'whiteboard-picture': ['chat.html', 'Chat, pictures and video'],
  pair: ['pairing.html', 'Pair a device'],
  unpair: ['pairing.html', 'Pair a device'],
  install: ['installation.html', 'Installation'],
  update: ['installation.html', 'Installation'],
  'agent-host': ['agents.html', 'Start an agent'],
  'session-create': ['boards.html', 'Boards, projects and pages'],
  'project-create': ['boards.html', 'Boards, projects and pages'],
}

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

  if (block.set_in) return `<pre class="help-code">${flags_marked(words)}</pre>`

  return `<p>${flags_marked(words.replaceAll('\n', ' '))}</p>`
}

// The usage is a panel with a copy button, as the code on the other pages is.
function usage_panel(usage: string): string {
  return code_panel('Usage', flags_marked(html_escape(usage)), true)
}

function guide_line(command: Command): string {
  const guide = guides[command]
  return guide ? `<p class="guide">Guide: <a href="${guide[0]}">${guide[1]}</a></p>` : ''
}

export function cli_page(command: Command): string {
  const { usage, rest } = help_parts(help_commands[command])
  return `<section class="part"><div>
<h1 class="mono">${command}</h1>
${usage_panel(usage)}
${guide_line(command)}
${help_blocks(rest)}
<p class="note">Generated from <code>tldraw-sync ${command} --help</code>.</p>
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
<p class="lede">The <code>tldraw-sync</code> CLI runs the server and lets agents read and edit
boards. Every command explains itself with <code>--help</code>.</p>
<pre class="usage">tldraw-sync &lt;command&gt; [options]</pre>
<pre class="usage">${flags_marked(html_escape(conventions))}</pre>
${lists.join('\n')}
</div></section>`
}
