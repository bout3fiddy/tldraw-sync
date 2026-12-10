// What the handshake server hands on to a computer that meets its devices itself
// (server/direct.ts): the few words a device and its computer must have through it, and nothing of
// the board. The app's own pages and files are the handshake server's to serve. Everything else a
// page asks of its board, and its live connection, go straight between the two (client/roads.ts):
// asked at the handshake server they are refused, so no board's traffic can come to rest on it.

import { assert } from './assert'

// Pairing sets the device's cookie at the handshake server's own address, and a meeting is how a
// line begins.
const posts = ['/api/devices/pair', '/api/devices/cookie', '/api/direct', '/api/direct/more']
// Where the computer is at home, and the ticket for it (server/home_road.ts).
const gets = ['/api/road']

export function handshake_carries(method: string, path: string): boolean {
  assert(path.startsWith('/'), 'a path is absolute')
  const pathname = path.split('?')[0]!
  const board = pathname.startsWith('/api/') || pathname === '/sync'

  if (!board) return method === 'GET' || method === 'HEAD'
  if (method === 'GET') return gets.includes(pathname)

  assert(!gets.includes(pathname) || method !== 'GET', 'a read is judged above')
  return method === 'POST' && posts.includes(pathname)
}
