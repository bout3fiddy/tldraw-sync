// Why a page and its computer could not find each other, from where each could be found: said
// to the person in one plain sentence, so they know it is the network they are on and not the
// board. Each side is found at its own addresses and at those a server outside saw it come
// from; two sides meet when each can send to an address of the other that lets it in.

import { assert } from './assert'

// One place a side said it can be found at, as its candidate line says it.
export type Found = { readonly kind: 'host' | 'outside' | 'other'; readonly v6: boolean }

// The first four are the network's doing; the last two are not, and say so in words of their own.
export type Why =
  | 'web_only'
  | 'no_way_between'
  | 'turned_away'
  | 'computer_unseen'
  | 'pages_full'
  | 'browser_cannot'

// Said after "Your computer cannot be reached from this network.", but for the last two.
export const why_words: Record<Why, string> = {
  web_only: 'It lets nothing through but web pages.',
  no_way_between:
    'It has no IPv6 and gives every connection a different address, so the two cannot meet.',
  turned_away: 'A firewall, here or at home, turns the connection away.',
  computer_unseen: 'Your computer could not say where it is. It may be offline.',
  pages_full: 'This device has too many pages of the board open. Close one and this one connects.',
  browser_cannot: 'This browser cannot connect straight to your computer.',
}

const not_the_network: readonly Why[] = ['pages_full', 'browser_cannot']

export const blocked_words = (why: Why): string => {
  assert(why in why_words, 'a reason is one of those known')
  if (not_the_network.includes(why)) return why_words[why]
  return `Your computer cannot be reached from this network. ${why_words[why]}`
}

// A candidate line, `candidate:<foundation> 1 udp <priority> <address> <port> typ <type> …`.
export function found_read(candidate: string): Found | null {
  assert(typeof candidate === 'string', 'a candidate is a line of text')
  const words = candidate.trim().split(/\s+/)
  const at = words.indexOf('typ')

  if (at < 5 || words.length <= at + 1 || words[2]?.toLowerCase() !== 'udp') return null

  const address = words[4]!
  const type = words[at + 1]!
  const kind = type === 'host' ? 'host' : type === 'srflx' || type === 'prflx' ? 'outside' : 'other'
  // A name stands for an address the browser keeps to itself: of which family is not said.
  const v6 = address.includes(':')
  assert(kind === 'host' || kind === 'outside' || kind === 'other', 'a kind is one of three')
  return { kind, v6 }
}

// Every candidate line of a description (an offer or an answer), read.
export function found_in(sdp: string): Found[] {
  assert(typeof sdp === 'string', 'a description is text')
  const lines = sdp.split(/\r?\n/).filter((line) => line.startsWith('a=candidate:'))
  const found = lines.map((line) => found_read(line.slice(2))).filter((one) => one !== null)
  assert(found.length <= lines.length, 'no more is found than was said')
  return found
}

export function direct_why(page: readonly Found[], computer: readonly Found[]): Why {
  assert(Array.isArray(page) && Array.isArray(computer), 'each side says where it was found')
  const outside = (side: readonly Found[]) => side.some((one) => one.kind === 'outside')
  const v6 = (side: readonly Found[]) => side.some((one) => one.v6)

  if (computer.length === 0) return 'computer_unseen'
  // Nothing outside saw the page come: whatever is not a web page is stopped on its way out.
  if (!outside(page) && !v6(page)) return 'web_only'
  if (v6(page) && v6(computer)) return 'turned_away'
  return 'no_way_between'
}
