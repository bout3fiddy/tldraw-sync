import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { generation_valid } from '../shared/generation'
import { board_id_pattern } from '../shared/board_session'
import { credential_pattern, owner_pattern, type Binding } from '../shared/whiteboard'
import { descriptor_read_bounded } from './proposal_reader'

const refused = () => new Error('Use a private regular binding file under a safe absolute path.')
const uid = process.getuid?.()

export function binding_directory(file: string, create: boolean): string {
  if (!path.isAbsolute(file) || file !== path.resolve(file) || file.length > 4096) throw refused()

  const parent = path.dirname(file)
  let current = path.parse(file).root

  for (const part of parent.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    let stat = fs.lstatSync(current, { throwIfNoEntry: false })

    if (!stat && create) {
      fs.mkdirSync(current, { mode: 0o700, recursive: true })
      stat = fs.lstatSync(current)
    }

    if (!stat?.isDirectory() || (stat.uid !== uid && stat.uid !== 0)) throw refused()

    if (stat.mode & 0o022 && !(stat.uid === 0 && stat.mode & 0o1000)) throw refused()
  }

  const stat = fs.statSync(parent)

  if (stat.uid !== uid || stat.mode & 0o022) throw refused()

  return parent
}

export function private_text(file: string, recover_binding = false): string {
  const flags = fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_RDONLY
  const fd = fs.openSync(file, flags)

  try {
    const stat = fs.fstatSync(fd)

    if (stat.uid !== uid || (stat.mode & 0o777) !== 0o600) throw refused()

    if (stat.nlink !== 1 && !(recover_binding && stat.nlink === 2)) throw refused()

    const result = descriptor_read_bounded(fd, 4096)

    if (result.kind !== 'read') throw refused()

    const text = new TextDecoder().decode(result.bytes)

    if (stat.nlink === 2) retire_partial(file, text, fd, stat)

    return text
  } finally {
    fs.closeSync(fd)
  }
}

// Recover exactly the short interval between linking a complete file and retiring its temporary
// name. Never unlink a path unless it is the installer's nonce and the very same inode.
function retire_partial(file: string, text: string, fd: number, stat: fs.Stats): void {
  const install = JSON.parse(text)?.install

  if (typeof install !== 'string' || !/^[0-9a-f-]{36}$/.test(install)) throw refused()

  const temp = path.join(path.dirname(file), `.${install}.partial`)

  if (temp === file) throw refused()

  const other = fs.lstatSync(temp, { throwIfNoEntry: false })

  if (other) {
    if (!other.isFile() || other.dev !== stat.dev || other.ino !== stat.ino) throw refused()

    fs.rmSync(temp, { force: true })
  }

  if (fs.fstatSync(fd).nlink !== 1) throw refused()
}

export function binding_read(file: string): Binding {
  binding_directory(file, false)
  const data = JSON.parse(private_text(file, true)) as Binding | null

  if (
    !data ||
    typeof data.session !== 'string' ||
    !board_id_pattern.test(data.session) ||
    data.session === 'default' ||
    typeof data.owner !== 'string' ||
    !owner_pattern.test(data.owner) ||
    typeof data.token !== 'string' ||
    !credential_pattern.test(data.token) ||
    (data.generation !== undefined && !generation_valid(data.generation))
  )
    throw refused()

  const generation = data.generation ? { generation: data.generation } : {}
  return { session: data.session, owner: data.owner, token: data.token, ...generation }
}

// Install without replacing even a concurrently created file. Only a complete, private inode
// is ever visible under the requested name. Repeating a link checks, rather than rewrites, it.
export function binding_install(file: string, binding: Binding): void {
  const parent = binding_directory(file, true)
  const install = crypto.randomUUID()
  const temp = path.join(parent, `.${install}.partial`)
  const fd = fs.openSync(temp, 'wx', 0o600)

  try {
    try {
      fs.writeFileSync(fd, JSON.stringify({ ...binding, install }))
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }

    try {
      fs.linkSync(temp, file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  } finally {
    fs.rmSync(temp, { force: true })
  }

  const installed = binding_read(file)

  if (
    installed.owner !== binding.owner ||
    installed.session !== binding.session ||
    installed.token !== binding.token ||
    installed.generation !== binding.generation
  )
    throw refused()

  const dir = fs.openSync(parent, 'r')

  try {
    fs.fsyncSync(dir)
  } finally {
    fs.closeSync(dir)
  }
}

// A folder that holds a binding a board at most, and what was left before bindings were pruned.
const bindings_scanned_max = 10_000

// Lets go of the private bindings kept in `directory` (server_run.ts) whose terms no host holds
// now: each is named by the revision of its term, and `live` names the terms held. Its host has
// left its board, given it up to another host, or lost it with the board, and its token opens
// nothing. A revision is never issued again, so no name is ever used twice. Returns how many went.
export function bindings_prune(directory: string, live: ReadonlySet<string>): number {
  assert(path.isAbsolute(directory), 'bindings are pruned by their full path')
  let names: string[]

  try {
    names = fs.readdirSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0

    throw error
  }

  let removed = 0

  for (const name of names.slice(0, bindings_scanned_max)) {
    const revision = /^([0-9a-f]{64})\.json$/u.exec(name)?.[1]

    if (revision === undefined || live.has(revision)) continue

    fs.rmSync(path.join(directory, name), { force: true })
    removed += 1
  }

  assert(removed <= names.length, 'only bindings that were there go')
  return removed
}
