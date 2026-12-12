// The documentation's pages, in the order their lists show them. A page's words are in
// pages/<slug>.html; the CLI's pages are made from its own help, so they cannot fall behind it.
import type { Command } from '../cli/help'

export type Tab = 'Get started' | 'Guides' | 'CLI reference' | 'Architecture' | 'Security'
export type Page = { readonly slug: string; readonly title: string }
export type Group = { readonly tab: Tab; readonly name: string; readonly pages: Page[] }

const page = (slug: string, title: string): Page => ({ slug, title })

export const cli_slug = (command: Command) => `cli-${command}`

// Every command has one place in these lists; the test holds them to that.
export const cli_groups: Record<string, Command[]> = {
  'Board': ['start', 'serve', 'status', 'fetch', 'stop'],
  'Devices and agents': ['install', 'update', 'pair', 'unpair', 'agent-host'],
  'Boards and projects': [
    'session-list',
    'session-create',
    'session-rename',
    'session-move',
    'project-list',
    'project-create',
    'project-move',
  ],
  'Packs': ['pack-list', 'pack-get', 'pack-remove', 'pack-give', 'pack-take'],
  'Features': ['feature-list', 'feature-on', 'feature-off'],
  'To dos': ['todo-list', 'todo-suggest', 'todo-add'],
  'Take requests': [
    'whiteboard-directives',
    'whiteboard-join',
    'whiteboard-listen',
    'whiteboard-next',
    'whiteboard-poll',
    'whiteboard-ack',
    'whiteboard-say',
    'whiteboard-key',
    'whiteboard-ask',
  ],
  'Request attachments': [
    'whiteboard-crop',
    'whiteboard-voice',
    'whiteboard-video',
    'whiteboard-take',
  ],
  'Draw': [
    'whiteboard-scene',
    'whiteboard-edit',
    'whiteboard-render',
    'whiteboard-map',
    'whiteboard-draw',
    'whiteboard-show',
    'whiteboard-picture',
    'script-try',
  ],
  'Members and links': [
    'whiteboard-members',
    'whiteboard-revoke',
    'whiteboard-replace',
    'whiteboard-link',
    'whiteboard-inspect',
    'whiteboard-attach',
    'whiteboard-wake',
  ],
}

export const groups: Group[] = [
  {
    tab: 'Get started',
    name: 'Get started',
    pages: [
      page('index', 'Introduction'),
      page('installation', 'Installation'),
      page('pairing', 'Pair a device'),
      page('agents', 'Start an agent'),
    ],
  },
  {
    tab: 'Get started',
    name: 'Configuration',
    pages: [
      page('agents-toml', 'agents.toml'),
      page('voice', 'Voice'),
      page('remote-access', 'HTTPS and remote access'),
    ],
  },
  { tab: 'Get started', name: 'Operations', pages: [page('operations', 'Run and troubleshoot')] },
  {
    tab: 'Guides',
    name: 'On the board',
    pages: [
      page('sketch-and-talk', 'Talk while you sketch'),
      page('chat', 'Chat, pictures and video'),
      page('interactive', 'Interactive drawings'),
      page('code-references', 'Code references'),
      page('several-agents', 'Several agents'),
      page('home-settings', 'Home and Settings'),
      page('boards', 'Boards, projects and pages'),
      page('multiplayer', 'Guest multiplayer'),
      page('packs', 'Packs'),
    ],
  },
  { tab: 'Guides', name: 'Build on it', pages: [page('your-own-agent', 'Connect your own agent')] },
  {
    tab: 'CLI reference',
    name: 'Command line',
    pages: [page('cli', 'Overview')],
  },
  ...Object.entries(cli_groups).map(([name, list]): Group => ({
    tab: 'CLI reference',
    name,
    pages: list.map((command) => page(cli_slug(command), command)),
  })),
  {
    tab: 'Architecture',
    name: 'System',
    pages: [
      page('architecture', 'Overview'),
      page('architecture-requests', 'A request'),
      page('architecture-edits', 'Edits and sync'),
      page('architecture-storage', 'Storage'),
      page('architecture-access', 'Pairing and access'),
      page('architecture-scripts', 'Board scripts'),
    ],
  },
  {
    tab: 'Architecture',
    name: 'Parts',
    pages: [
      page('architecture-agents', 'Agents and the host'),
      page('architecture-handshake', 'The handshake server'),
    ],
  },
  {
    tab: 'Security',
    name: 'Security',
    pages: [
      page('security', 'Overview'),
      page('security-devices', 'Devices and pairing'),
      page('security-handshake', 'The handshake server and your name'),
      page('security-agents', 'Agents and permissions'),
      page('security-scripts', 'Board scripts'),
      page('security-data', 'Your data'),
      page('security-limits', 'Limits and testing'),
    ],
  },
  { tab: 'Architecture', name: 'Contributing', pages: [page('codebase', 'Codebase and tests')] },
]

export const pages_all: Page[] = groups.flatMap((group) => group.pages)
export const cli_commands_listed: Command[] = Object.values(cli_groups).flat()
