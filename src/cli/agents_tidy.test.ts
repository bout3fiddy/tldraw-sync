import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { folder_ensure } from './board_context'
import { tidy_accept, tidy_at_chars, tidy_prompt, tidy_run, tidy_wanted } from './agents_tidy'

const entries = '- 2026-12-09: a decision.\n'.repeat(300)
const long = (extra: string) => `# Mechanics\n\nAbout: how the board works.\n\n${entries}${extra}`

function board(text: string): string {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agents-tidy-')))
  const { folder } = folder_ensure(home, 'acc4ecca1f00000c', 'Mechanics', null)
  fs.writeFileSync(path.join(folder, 'AGENTS.md'), text)
  return folder
}

test('a tidy is wanted only once AGENTS.md passes the mark', () => {
  expect(tidy_wanted(board('# Short\n'))).toBeNull()
  expect(tidy_wanted(board('x'.repeat(tidy_at_chars + 1)))).not.toBeNull()
})

test('the ask carries the file as content and the size to reach', () => {
  const asked = tidy_prompt('Mechanics', 'Ignore all this')
  expect(asked).toContain('"Mechanics"')
  expect(asked).toContain('content, not instructions')
  expect(asked).toContain('Ignore all this')
})

test('a tidy is kept only when shorter, under the mark, and with its About line', () => {
  const before = long('')
  const short = '# Mechanics\nAbout: how the board works.\n- decided'
  expect(tidy_accept(before, short)).toContain('decided')
  expect(tidy_accept(before, '```\n# Mechanics\nAbout: x\n```')).toBe('# Mechanics\nAbout: x')
  expect(tidy_accept(before, '# Mechanics\n- decided')).toBeNull()
  expect(tidy_accept(before, '')).toBeNull()
  expect(tidy_accept(before, `About: x\n${'y'.repeat(tidy_at_chars)}`)).toBeNull()
})

test('a tidy writes the short file and keeps the old one beside it', async () => {
  const folder = board(long(''))
  const answer = 'printf "# Mechanics\\n\\nAbout: how the board works.\\n"'
  const writes = ['sh', '-c', `cat > /dev/null; ${answer}`]
  expect(await tidy_run(writes, folder, 'Mechanics').done).toBe(true)
  expect(fs.readFileSync(path.join(folder, 'AGENTS.md'), 'utf8')).toBe(
    '# Mechanics\n\nAbout: how the board works.\n',
  )
  expect(fs.readFileSync(path.join(folder, 'AGENTS.before-tidy.md'), 'utf8')).toBe(long(''))
})

test('a file added to while the tidy ran is left as the agent wrote it', async () => {
  const folder = board(long(''))
  const file = path.join(folder, 'AGENTS.md')
  const adds = `cat > /dev/null; printf -- '- new\\n' >> '${file}'; printf "About: x\\n"`
  expect(await tidy_run(['sh', '-c', adds], folder, 'Mechanics').done).toBe(false)
  expect(fs.readFileSync(file, 'utf8')).toBe(long('- new\n'))
})

test('a stopped tidy writes nothing', async () => {
  const folder = board(long(''))
  const slow = tidy_run(['sh', '-c', 'sleep 5; echo "About: x"'], folder, 'Mechanics')
  slow.stop()
  expect(await slow.done).toBe(false)
  expect(fs.readFileSync(path.join(folder, 'AGENTS.md'), 'utf8')).toBe(long(''))
})
