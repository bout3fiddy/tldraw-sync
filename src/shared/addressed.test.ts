import { expect, test } from 'bun:test'
import { address_matches, address_set, addressed_to } from './addressed'

const names = ['Agent', 'acme', 'acme usd', 'FastBridge']

test('a message names an agent only at its start, whole, in any case', () => {
  expect(addressed_to('@fastbridge why two hops?', names)).toBe('FastBridge')
  expect(addressed_to('  @ACME, check this', names)).toBe('acme')
  expect(addressed_to('@acme usd settle', names)).toBe('acme usd')
  expect(addressed_to('@acme', names)).toBe('acme')

  for (const text of ['ask @acme', '@acmeish', '@nobody hi', 'acme', '', undefined, '@']) {
    expect(addressed_to(text, names)).toBeNull()
  }

  expect(addressed_to('@acme hi', [])).toBeNull()
})

test('typing after @ narrows the names until one is written out', () => {
  expect(address_matches('@', names)).toEqual(names)
  expect(address_matches('@a', names)).toEqual(['Agent', 'acme', 'acme usd'])
  expect(address_matches('@fa', names)).toEqual(['FastBridge'])
  expect(address_matches('@acme ', names)).toEqual([])
  expect(address_matches('@zz', names)).toEqual([])
  expect(address_matches('hello @a', names)).toEqual([])
})

test('choosing a name addresses the message and keeps its words', () => {
  expect(address_set('why two hops?', names, 'FastBridge')).toBe('@FastBridge why two hops?')
  expect(address_set('@acme why?', names, 'FastBridge')).toBe('@FastBridge why?')
  expect(address_set('@fa', names, 'FastBridge')).toBe('@FastBridge ')
  expect(address_set('@', names, 'acme')).toBe('@acme ')
  expect(address_set('@acme usd why?', names, null)).toBe('why?')
  expect(address_set('plain', names, null)).toBe('plain')
})
