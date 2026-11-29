import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { wake_receiver_valid } from '../shared/wake'

// Trust the login home, not a caller-supplied directory, URL or executable. Only the receiver
// creates the directory and endpoint. The daemon never fixes permissions or follows a symlink.
export function receiver_path(name: string, create = false) {
  if (!wake_receiver_valid(name) || !process.getuid) throw Error('Invalid receiver name or OS.')

  const home = os.homedir()
  const uid = process.getuid()
  const parent = fs.lstatSync(home)

  if (
    !parent.isDirectory() ||
    parent.uid !== uid ||
    (parent.mode & 0o022) !== 0 ||
    fs.realpathSync(home) !== home
  )
    throw Error('Unsafe home directory.')

  const directory = path.join(home, '.board-rx')
  const socket = path.join(directory, `${name}.sock`)

  // Darwin sockaddr_un.sun_path holds 104 bytes including the terminator.
  if (Buffer.byteLength(socket) > 103) throw Error('Socket path exceeds 103 bytes.')

  if (create) fs.mkdirSync(directory, { mode: 0o700, recursive: true })

  const stat = fs.lstatSync(directory)

  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o777) !== 0o700) {
    throw Error('Receiver directory must be private (0700).')
  }

  return socket
}

export function receiver_endpoint(name: string) {
  const socket = receiver_path(name)
  const stat = fs.lstatSync(socket)

  if (!stat.isSocket() || stat.uid !== process.getuid!() || (stat.mode & 0o777) !== 0o600) {
    throw Error('Receiver endpoint must be a private socket (0600).')
  }

  return socket
}
