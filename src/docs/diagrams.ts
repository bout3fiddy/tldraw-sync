// The documentation's system diagrams. Each says only what the code does; change one with the
// code it draws. Coordinates are on a canvas 960 units wide (diagram.ts).
import type { Arrow, Card, Diagram, Role, Zone } from './diagram'

const card = (
  id: string,
  role: Role,
  [x, y, w, h]: [number, number, number, number],
  title: string,
  body: string,
): Card => ({ id, role, x, y, w, h, title, body })

const zone = (label: string, [x, y, w, h]: number[], cards: Card[]): Zone => ({
  label,
  x: x!,
  y: y!,
  w: w!,
  h: h!,
  cards,
})

type Path = Arrow['path']

const arrow = (
  from: string,
  to: string,
  says: string,
  role: Role,
  path: Path,
  at: [number, number],
  both = false,
): Arrow => ({ from, to, says, role, path, at, both })

const overview: Diagram = {
  title: 'System / one computer runs the board',
  sub: 'screens and agents are both its clients',
  height: 480,
  zones: [
    zone('Your devices', [0, 0, 204, 480], [
      card('draw', 'device', [12, 70, 180, 110], 'Draw page',
        'Tablet or phone: the canvas, the chat, pen and voice.'),
      card('stage', 'device', [12, 270, 180, 110], 'Stage',
        'Local read-only view. Renders snapshots when agents ask.'),
    ]),
    zone('Your computer', [256, 0, 484, 480], [
      card('server', 'board', [272, 70, 200, 110], 'Board server',
        'One process. A sync room, journal and chat for each board.'),
      card('data', 'store', [272, 355, 200, 110], 'Data folder',
        'Snapshots, journals, chat and pictures, replaced atomically.'),
      card('host', 'board', [540, 70, 180, 110], 'Agent host',
        'One per started agent. Requests in, steps and answers out.'),
      card('agent', 'agent', [540, 215, 180, 110], 'Your agent',
        'Your own sign-in, working in the folder you chose.'),
      card('ear', 'agent', [540, 355, 180, 110], 'Transcription',
        'Converts speech to text: local Whisper or a hosted API.'),
    ]),
    zone('Elsewhere', [760, 0, 200, 480], [
      card('handshake', 'cloud', [772, 70, 176, 110], 'Handshake server',
        'A Cloudflare Worker: app files, pairing, and the handshake when you are away.'),
      card('provider', 'agent', [772, 215, 176, 110], 'Model provider',
        'Anthropic, OpenAI or Google receives what the agent reads.'),
    ]),
  ],
  arrows: [
    arrow('draw', 'server', 'sync', 'device', [[192, 125], [272, 125]], [232, 112], true),
    arrow('stage', 'server', 'sync', 'device',
      [[192, 325], [232, 325], [232, 155], [272, 155]], [232, 240], true),
    arrow('server', 'host', 'requests', 'board', [[472, 125], [540, 125]], [506, 112], true),
    arrow('host', 'agent', 'stdio', 'agent', [[630, 180], [630, 215]], [662, 197], true),
    arrow('agent', 'server', 'CLI edits', 'agent',
      [[540, 270], [440, 270], [440, 180]], [490, 257]),
    arrow('server', 'data', 'save', 'store', [[340, 180], [340, 355]], [340, 268]),
    arrow('host', 'ear', 'transcribe', 'agent',
      [[720, 155], [735, 155], [735, 410], [720, 410]], [737, 370]),
    arrow('agent', 'provider', 'API', 'agent', [[720, 270], [772, 270]], [750, 257], true),
    arrow('server', 'handshake', 'handshake', 'cloud',
      [[372, 70], [372, 42], [860, 42], [860, 70]], [620, 42]),
  ],
  foot: 'Restart the board → screens reconnect, and each listener is sent its unfinished ' +
    'requests again.',
}

const requests: Diagram = {
  title: 'Request / from a sketch to an answer',
  sub: 'saved before it is acknowledged, claimed by one agent',
  height: 390,
  zones: [
    zone('Device', [0, 0, 232, 390], [
      card('send', 'device', [12, 40, 208, 118], 'Draw and send',
        'Words, voice, a talked sketch, a selection or pictures. Kept on the device until ' +
          'confirmed.'),
      card('chat', 'device', [12, 250, 208, 118], 'Chat',
        'Long-polls the board and shows the agent’s status, then its answer.'),
    ]),
    zone('Board server', [262, 0, 420, 390], [
      card('journal', 'store', [276, 40, 180, 118], 'events.state',
        'The request is on disk before the receipt is sent.'),
      card('claim', 'board', [522, 40, 146, 118], 'Claim',
        '@Name picks the agent. Otherwise a free one.'),
    ]),
    zone('Agent', [716, 0, 244, 390], [
      card('listener', 'board', [730, 40, 218, 118], 'Listener',
        'Receives one JSON frame. Speech is transcribed before it is handed on.'),
      card('work', 'agent', [730, 250, 218, 118], 'Agent',
        'Marks the shapes it is on, edits the drawing, writes the answer.'),
    ]),
  ],
  arrows: [
    arrow('send', 'journal', 'POST', 'device', [[220, 99], [276, 99]], [248, 86]),
    arrow('journal', 'claim', 'queued', 'store', [[456, 99], [522, 99]], [489, 86]),
    arrow('claim', 'listener', 'WS', 'board', [[668, 99], [730, 99]], [699, 86]),
    arrow('listener', 'work', 'turn', 'agent', [[839, 158], [839, 250]], [866, 204]),
    arrow('work', 'journal', 'ack: working → updated', 'agent',
      [[730, 309], [366, 309], [366, 158]], [545, 309]),
    arrow('journal', 'chat', 'long poll', 'device',
      [[276, 135], [248, 135], [248, 309], [220, 309]], [248, 220]),
  ],
  foot: 'Connection lost → the listener reconnects and gets its unfinished requests again. A ' +
    'resend with the same key returns the same receipt.',
}

const edits: Diagram = {
  title: 'Edit / an agent changes the drawing',
  sub: 'checked against what it read, journaled, undoable in one step',
  height: 420,
  zones: [
    zone('Agent', [0, 0, 232, 420], [
      card('scene', 'agent', [12, 40, 208, 110], 'whiteboard-scene',
        'Reads records, a SHA-256 hash for each, and base_sequence.'),
      card('edit', 'agent', [12, 215, 208, 110], 'whiteboard-edit',
        'Adds, updates and deletes. A change names the hash it read.'),
    ]),
    zone('Board server', [262, 0, 440, 420], [
      card('check', 'board', [280, 215, 186, 110], 'Check',
        'One write at a time per board. One conflict refuses the whole edit.'),
      card('journal', 'store', [510, 40, 178, 110], 'native.journal',
        'The intent is saved with the records before and after.'),
      card('room', 'board', [510, 215, 178, 110], 'Sync room',
        'Applies it in one store update.'),
    ]),
    zone('Screens', [732, 0, 228, 420], [
      card('screens', 'device', [744, 215, 204, 110], 'Every device',
        'Draws the change. Undo names the revision to take back.'),
    ]),
  ],
  arrows: [
    arrow('scene', 'edit', 'hashes', 'agent', [[116, 150], [116, 215]], [146, 182]),
    arrow('edit', 'check', 'JSON', 'agent', [[220, 270], [280, 270]], [247, 257]),
    arrow('check', 'journal', '1 · record', 'store',
      [[373, 215], [373, 95], [510, 95]], [420, 95]),
    arrow('journal', 'room', '2 · apply', 'board', [[599, 150], [599, 215]], [635, 182]),
    arrow('room', 'screens', '3 · push', 'board', [[688, 270], [744, 270]], [717, 257]),
    arrow('screens', 'check', 'undo · redo', 'device',
      [[846, 325], [846, 375], [373, 375], [373, 325]], [610, 375]),
  ],
  foot: 'Stale hash → exit 5, nothing written. Crash mid-edit → on the next start the pending ' +
    'revision counts only if the drawing shows it.',
}

const storage: Diagram = {
  title: 'Storage / a save that survives a crash',
  sub: 'write aside, flush, rename, and verify on every read',
  height: 420,
  zones: [
    zone('What changes', [0, 0, 232, 420], [
      card('pen', 'device', [12, 40, 208, 100], 'Drawing',
        'Saved 1 s after changes pause, and 5 s at most.'),
      card('chat', 'board', [12, 175, 208, 100], 'Chat and requests',
        'Written before a receipt is returned.'),
    ]),
    zone('Atomic write', [262, 0, 420, 420], [
      card('temp', 'store', [276, 40, 176, 100], '1 · New file',
        'Write a .tmp beside the old one and fsync it.'),
      card('rename', 'store', [492, 40, 176, 100], '2 · Rename',
        'Rename it over the old file and fsync the folder.'),
      card('envelope', 'store', [276, 175, 392, 100], 'Envelope',
        'One header line with the kind, size and checksum, then the payload. Checked on every ' +
          'read.'),
    ]),
    zone('data/sessions/&lt;id&gt;/', [716, 0, 244, 420], [
      card('snapshot', 'board', [730, 40, 218, 76], 'board.snapshot', 'The drawing.'),
      card('revisions', 'board', [730, 132, 218, 76], 'native.journal', 'Agent revisions.'),
      card('events', 'board', [730, 224, 218, 76], 'events.state', 'Chat and requests.'),
      card('media', 'board', [730, 316, 218, 90], 'pictures/ videos/',
        'Named by the SHA-256 of their bytes.'),
    ]),
  ],
  arrows: [
    arrow('pen', 'temp', 'save', 'device', [[220, 90], [276, 90]], [248, 77]),
    arrow('chat', 'temp', 'save', 'board',
      [[220, 225], [248, 225], [248, 115], [276, 115]], [248, 170]),
    arrow('temp', 'rename', '', 'store', [[452, 90], [492, 90]], [472, 77]),
    arrow('rename', 'snapshot', 'in place', 'store', [[668, 78], [730, 78]], [699, 65]),
  ],
  foot: 'Crash at any point → the old file or the new one. A damaged snapshot or journal stops ' +
    'the start: the board never starts empty over your work.',
}

const access: Diagram = {
  title: 'Access / how a device reaches your computer',
  sub: 'one HTTPS address everywhere, then a direct peer-to-peer connection',
  height: 440,
  zones: [
    zone('Paired devices', [0, 0, 232, 440], [
      card('home', 'device', [12, 40, 208, 100], 'On your network',
        'Opens the handshake server URL; WebRTC connects over local Wi-Fi.'),
      card('away', 'device', [12, 290, 208, 100], 'Anywhere',
        'Same URL and Home Screen icon; WebRTC connects across the internet.'),
    ]),
    zone('Cloudflare', [340, 0, 250, 440], [
      card('names', 'cloud', [354, 40, 222, 110], 'Names',
        'Issues your computer’s identity and handshake address. No certificates.'),
      card('handshake', 'cloud', [354, 280, 222, 120], 'Handshake server',
        'Serves verified app builds and relays WebRTC signaling. Otherwise 404.'),
    ]),
    zone('Your computer', [716, 0, 244, 440], [
      card('board', 'board', [730, 165, 218, 110], 'Board server',
        'Checks the device token and the origin of every write, direct or not.'),
    ]),
  ],
  arrows: [
    arrow('home', 'handshake', 'HTTPS', 'device',
      [[220, 90], [290, 90], [290, 315], [354, 315]], [290, 200]),
    arrow('away', 'handshake', 'HTTPS', 'device', [[220, 340], [354, 340]], [286, 327]),
    arrow('board', 'names', 'identity once', 'cloud',
      [[839, 165], [839, 95], [576, 95]], [700, 95]),
    arrow('board', 'handshake', 'one outbound wss', 'cloud',
      [[839, 275], [839, 340], [576, 340]], [705, 340]),
    arrow('away', 'board', 'WebRTC, direct', 'device',
      [[116, 390], [116, 420], [900, 420], [900, 275]], [480, 420], true),
  ],
  foot: 'Board data flows directly between browser and computer, encrypted. Cloudflare never ' +
    'sees it. If direct fails, the board tells you why.',
}

const scripts: Diagram = {
  title: 'Script / a drawing that answers back',
  sub: 'started by a touch, run with no network and no page',
  height: 380,
  zones: [
    zone('Board page', [0, 0, 232, 380], [
      card('shape', 'device', [12, 140, 208, 110], 'A shape with a script',
        'Runs only after you touch it. Changed code needs a new touch.'),
    ]),
    zone('Sandboxed frame', [292, 0, 300, 380], [
      card('worker', 'agent', [310, 140, 264, 110], 'Worker',
        'No network, page or storage: the frame’s policy is default-src ’none’.'),
    ]),
    zone('What it can do', [668, 0, 292, 380], [
      card('screen', 'device', [684, 50, 260, 100], 'On this screen',
        'Label, hide, show and pose shapes, move the view, play tones.'),
      card('shared', 'board', [684, 240, 260, 100], 'The shared drawing',
        'board.edit: rate limited and undoable.'),
    ]),
  ],
  arrows: [
    arrow('shape', 'worker', 'taps, drags', 'device', [[220, 195], [310, 195]], [262, 182]),
    arrow('worker', 'screen', 'calls', 'agent',
      [[574, 175], [630, 175], [630, 100], [684, 100]], [630, 137]),
    arrow('worker', 'shared', 'edits', 'board',
      [[574, 215], [630, 215], [630, 290], [684, 290]], [630, 252]),
  ],
  foot: 'A loop that never ends holds up only the worker. Stopping removes the frame and all ' +
    'it showed.',
}

const trust: Diagram = {
  title: 'Trust / who may reach what',
  sub: 'each layer checks again',
  height: 430,
  zones: [
    zone('Visitors', [0, 0, 232, 430], [
      card('stranger', 'device', [12, 40, 208, 100], 'Unpaired visitor',
        'No cookie and no pairing code. Sees no board data.'),
      card('paired', 'device', [12, 290, 208, 100], 'Paired device',
        'Authenticates with a unique token in an HttpOnly cookie.'),
    ]),
    zone('Cloudflare', [340, 0, 250, 430], [
      card('handshake', 'cloud', [354, 40, 222, 120], 'Handshake server',
        'Admits a paired cookie or a live code. Serves the app it checked. No board data.'),
      card('names', 'cloud', [354, 290, 222, 110], 'Names',
        'Holds your computer’s identity and handshake address. Never board data.'),
    ]),
    zone('Your computer', [716, 0, 244, 430], [
      card('server', 'board', [730, 40, 216, 120], 'Board server',
        'Checks the device and the origin of every write, direct or not.'),
      card('agent', 'agent', [730, 195, 216, 100], 'An agent',
        'Reaches one board with the key made for it.'),
      card('keys', 'store', [730, 325, 216, 90], 'Secrets',
        'Keys and tokens’ digests, readable by you alone.'),
    ]),
  ],
  arrows: [
    arrow('handshake', 'stranger', '404', 'cloud', [[354, 100], [220, 100]], [287, 87]),
    arrow('paired', 'handshake', 'cookie', 'device',
      [[220, 340], [290, 340], [290, 130], [354, 130]], [290, 235]),
    arrow('server', 'handshake', 'one outbound wss', 'cloud', [[730, 100], [576, 100]], [655, 87]),
    arrow('server', 'names', 'identity once', 'cloud',
      [[730, 140], [660, 140], [660, 345], [576, 345]], [660, 345]),
    arrow('agent', 'server', 'binding', 'agent', [[838, 195], [838, 160]], [875, 178]),
  ],
  foot: 'The board checks every request again, including those that arrive on a direct line.',
}

const pairing: Diagram = {
  title: 'Pairing / one code, one token per device',
  sub: 'the computer keeps only a digest of what it hands out',
  height: 380,
  zones: [
    zone('Your computer', [0, 0, 260, 380], [
      card('code', 'board', [14, 40, 232, 110], 'A code',
        'pair mints 128 random bits. Ten minutes, three devices, four codes at once.'),
      card('registry', 'store', [14, 250, 232, 110], 'devices.registry',
        'Only the SHA-256 of each token, for at most 32 devices.'),
    ]),
    zone('Board server', [350, 0, 260, 380], [
      card('gate', 'board', [364, 160, 232, 110], 'Pairing endpoint',
        'Exchanges a valid code for a unique device token.'),
    ]),
    zone('Your device', [700, 0, 260, 380], [
      card('qr', 'device', [714, 40, 232, 110], 'The code, scanned',
        'A QR code or a link, with the code in its address.'),
      card('cookie', 'device', [714, 250, 232, 110], 'The cookie',
        '256 random bits. HttpOnly, SameSite=Lax, Secure over HTTPS.'),
    ]),
  ],
  arrows: [
    arrow('code', 'qr', 'shown', 'board', [[246, 95], [714, 95]], [480, 82]),
    arrow('qr', 'gate', 'code', 'device', [[830, 150], [830, 190], [596, 190]], [713, 190]),
    arrow('gate', 'cookie', 'token', 'board', [[596, 245], [830, 245], [830, 250]], [713, 245]),
    arrow('gate', 'registry', 'digest', 'board',
      [[364, 270], [305, 270], [305, 305], [246, 305]], [305, 288]),
  ],
  foot: 'Lose a device → run unpair: every digest and code is wiped and open connections ' +
    'close. One device can be forgotten in Settings.',
}

const handshake: Diagram = {
  title: 'Handshake server / what it admits, serves and carries',
  sub: 'it carries no board data, and the visitor never receives a page the computer served',
  height: 430,
  zones: [
    zone('Visitor', [0, 0, 176, 430], [
      card('browser', 'device', [12, 60, 152, 110], 'A browser',
        'A paired cookie, or a live code.'),
      card('stranger', 'device', [12, 270, 152, 100], 'Unpaired visitor',
        'No cookie or code.'),
    ]),
    zone('Handshake server', [216, 0, 330, 430], [
      card('worker', 'cloud', [230, 40, 302, 100], 'Worker',
        'Rejects requests without a cookie or pairing code before waking anything.'),
      card('handshakeobj', 'cloud', [230, 190, 302, 110], 'The handshake server',
        'One per computer. Checks cookie, code and origin; sets cookies; carries the handshake.'),
    ]),
    zone('Builds', [586, 0, 170, 430], [
      card('release', 'cloud', [598, 60, 146, 110], 'Release “app”',
        'A pack for each build, from every push to main.'),
      card('keep', 'store', [598, 230, 146, 110], 'Checked copy',
        'Kept only if its files match the app id. 90 days.'),
    ]),
    zone('Your computer', [796, 0, 164, 430], [
      card('mac', 'board', [808, 190, 140, 110], 'Board server',
        'Names its build. Answers the handshake.'),
    ]),
  ],
  arrows: [
    arrow('browser', 'worker', 'HTTPS', 'device', [[164, 90], [230, 90]], [197, 77]),
    arrow('worker', 'stranger', '404', 'cloud',
      [[230, 125], [196, 125], [196, 320], [164, 320]], [196, 230]),
    arrow('worker', 'handshakeobj', 'admitted', 'cloud', [[381, 140], [381, 190]], [420, 165]),
    arrow('handshakeobj', 'release', 'fetch', 'cloud',
      [[532, 205], [565, 205], [565, 115], [598, 115]], [565, 160]),
    arrow('handshakeobj', 'keep', 'keep', 'cloud', [[532, 275], [598, 275]], [565, 262]),
    arrow('mac', 'handshakeobj', 'one outbound wss', 'board',
      [[878, 300], [878, 395], [381, 395], [381, 300]], [630, 395], true),
  ],
  foot: 'Computer offline → paired devices get 503, strangers still 404. Board data goes ' +
    'straight between page and computer, never here.',
}

const agents: Diagram = {
  title: 'Agents / a binding, a listener and a program',
  sub: 'each agent holds a key for one board and nothing else',
  height: 430,
  zones: [
    zone('Board server', [0, 0, 270, 430], [
      card('request', 'store', [14, 40, 242, 100], 'The request',
        'Kept before its receipt is sent. Carries the brief and the page’s note.'),
      card('folder', 'store', [14, 170, 242, 100], 'The board’s folder',
        'AGENTS.md, brief.md and a note for each page.'),
      card('members', 'board', [14, 300, 242, 110], 'Members',
        'A key for each agent, made for one board and one member.'),
    ]),
    zone('Agent host', [345, 0, 270, 430], [
      card('listener', 'board', [359, 40, 242, 100], 'Listener',
        'Keeps a connection open to the board, transcribes speech, passes on one request.'),
      card('desk', 'agent', [359, 160, 242, 110], 'Desk',
        'The agent on a small, fast model. Answers while the agent works.'),
      card('ask', 'board', [359, 278, 242, 80], 'Allow or Deny',
        'Shown on the board when a step needs it.'),
    ]),
    zone('Agent program', [690, 0, 270, 430], [
      card('program', 'agent', [704, 40, 242, 110], 'Claude, Codex or Antigravity',
        'Your own sign-in, working in the board’s folder.'),
      card('cli', 'agent', [704, 300, 242, 110], 'The CLI',
        'The same commands any agent uses. Each call carries its key.'),
    ]),
  ],
  arrows: [
    arrow('request', 'listener', 'request', 'board', [[256, 90], [359, 90]], [307, 77]),
    arrow('listener', 'program', 'turn', 'board', [[601, 90], [704, 90]], [652, 77]),
    arrow('program', 'cli', 'runs', 'agent', [[825, 150], [825, 300]], [855, 225]),
    arrow('cli', 'members', 'key', 'agent', [[704, 385], [256, 385]], [480, 372]),
  ],
  foot: 'Revoke or replace a member → its key stops working at once. A stopped listener is ' +
    'started again; only End, a deleted board or deleted data ends an agent.',
}

export const diagrams: Record<string, Diagram> = {
  overview,
  requests,
  edits,
  storage,
  access,
  scripts,
  trust,
  pairing,
  handshake,
  agents,
}
