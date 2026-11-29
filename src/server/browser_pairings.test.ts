import { expect, test } from 'bun:test'
import { SimulatedCrash, SimulatedDisk } from '../simulation/simulated_disk'
import { VirtualTime } from '../simulation/virtual_time'
import { BrowserPairings } from './browser_pairings'

const key = '1'.repeat(64)
const origin = 'http://mac.local:5173'
const session = 'aaaaaaaaaaaaaaaa'

test('redemption and invalidation persist before acknowledgement and survive restart', () => {
  const disk = new SimulatedDisk()
  const time = new VirtualTime()
  const open = () => new BrowserPairings(disk, time)
  const ledger = open()
  const code = ledger.issue(session)!
  const redeem = () => ledger.redeem(key, origin, session, code)
  disk.write_fault_armed = true
  expect(redeem).toThrow(SimulatedCrash)
  const token = redeem()!
  expect(token !== 'full' && token.length === 64).toBe(true)
  expect(redeem() === null).toBe(true)
  const saved = Buffer.from(disk.read('browser.pairings')!).toString()
  expect(saved.includes(token) || saved.includes(code)).toBe(false)
  const reopened = open()
  const valid = (grants: BrowserPairings) => grants.accepts(key, origin, token)
  expect(valid(reopened)).toBe(true)
  expect(reopened.accepts('2'.repeat(64), origin, token)).toBe(false)
  expect(reopened.accepts(key, origin + '0', token)).toBe(false)
  const revoke = () => reopened.revoke(key, origin, token)
  disk.write_fault_armed = true
  expect(revoke).toThrow(SimulatedCrash)
  expect(valid(reopened)).toBe(true)
  expect(valid(open())).toBe(true)
  revoke()
  expect(valid(reopened)).toBe(false)
  expect(valid(open())).toBe(false)
})

test('short-lived codes and the durable ledger reject overflow and reuse expired capacity', () => {
  const time = new VirtualTime()
  const ledger = new BrowserPairings(new SimulatedDisk(), time)
  const redeem = (code: string) => ledger.redeem(key, origin, session, code)
  const codes = Array.from({ length: 64 }, () => ledger.issue(session)!)
  expect(new Set(codes).size).toBe(64)
  expect(ledger.issue(session) === null).toBe(true)
  time.run_next(time.now_ms() + 5 * 60_000)
  expect(redeem(codes[0]!) === null).toBe(true)

  const devices = Array.from({ length: 32 }, () => redeem(ledger.issue(session)!)!)
  expect(devices.every((token) => ledger.accepts(key, origin, token))).toBe(true)
  expect(redeem(ledger.issue(session)!) === 'full').toBe(true)
  time.run_next(time.now_ms() + 180 * 24 * 60 * 60_000)
  expect(devices.some((token) => ledger.accepts(key, origin, token))).toBe(false)
  expect(ledger.accepts(key, origin, redeem(ledger.issue(session)!)!)).toBe(true)
})
