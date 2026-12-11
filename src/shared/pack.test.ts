import { expect, test } from 'bun:test'
import {
  list_parse,
  pack_json_parse,
  pack_title,
  repo_plain,
  version_compare,
  version_latest,
} from './pack'

const design = { name: 'design', about: 'Designs true to the app', repo: 'https://github.com/a/b' }

test('a list is read whole or not at all', () => {
  expect(list_parse(JSON.stringify({ packs: [design] }))).toEqual([design])
  expect(list_parse(JSON.stringify({ packs: [] }))).toEqual([])
  expect(list_parse(JSON.stringify({ packs: [design, design] }))).toBeNull()
  const misnamed = { ...design, name: 'Bad Name' }
  expect(list_parse(JSON.stringify({ packs: [design, misnamed] }))).toBeNull()
  expect(list_parse(JSON.stringify({ packs: [{ ...design, repo: 'ext::sh -c id' }] }))).toBeNull()
  expect(list_parse(JSON.stringify([design]))).toBeNull()
  expect(list_parse('not json')).toBeNull()
})

test('a list names no version: a release never touches it', () => {
  const [listed] = list_parse(JSON.stringify({ packs: [{ ...design, version: '9.9.9' }] }))!
  expect(listed).toEqual(design)
})

test('a pack is fetched over https or from a folder here, and nothing git would run', () => {
  expect(repo_plain('https://github.com/bout3fiddy/tldraw-sync-pack-design')).toBe(true)
  expect(repo_plain('/tmp/packs/design')).toBe(true)

  for (const repo of [
    'http://github.com/a/b',
    'git@github.com:a/b.git',
    'ext::sh -c id',
    '--upload-pack=id',
    'https://user:secret@github.com/a/b',
    'https://github.com/a/b\n--flag',
    'file:///tmp/a',
    '',
    7,
    null,
  ]) {
    expect(repo_plain(repo)).toBe(false)
  }
})

test('pack.json names the pack, says what it is about, and its version', () => {
  const named = { name: 'design', about: 'Designs true to the app', version: '0.1.0' }
  expect(pack_json_parse(JSON.stringify(named))).toEqual(named)
  expect(pack_json_parse(JSON.stringify({ ...named, version: '1.0' }))).toBeNull()
  expect(pack_json_parse(JSON.stringify({ ...named, version: '01.0.0' }))).toBeNull()
  expect(pack_json_parse(JSON.stringify({ ...named, name: '../up' }))).toBeNull()
  expect(pack_json_parse(JSON.stringify({ ...named, about: 'a\u0000b' }))).toBeNull()
  expect(pack_json_parse('[]')).toBeNull()
})

test('versions order by their numbers, not their letters', () => {
  expect(version_compare('0.9.0', '0.10.0')).toBeLessThan(0)
  expect(version_compare('1.0.0', '0.99.99')).toBeGreaterThan(0)
  expect(version_compare('2.3.4', '2.3.4')).toBe(0)
})

test('the latest release is the highest v tag, whatever else is tagged', () => {
  const tags = [
    'aaa\trefs/tags/v0.9.0',
    'bbb\trefs/tags/v0.10.0',
    'ccc\trefs/tags/v0.10.0^{}',
    'ddd\trefs/tags/v0.2',
    'eee\trefs/tags/draft',
    'fff\trefs/tags/v9.9.9-beta',
    'ggg\trefs/heads/v99.0.0',
  ].join('\n')
  expect(version_latest(tags)).toBe('0.10.0')
  expect(version_latest('')).toBeNull()
  expect(version_latest('aaa\trefs/tags/draft\n')).toBeNull()
})

test('a pack is called by its title, or by its name as words', () => {
  const named = { name: 'music-lab', about: 'Hum a tune', version: '0.1.0' }
  expect(pack_title(named)).toBe('Music lab')
  expect(pack_title({ ...named, title: 'Music Lab' })).toBe('Music Lab')
  expect(pack_json_parse(JSON.stringify({ ...named, title: 'Music Lab' }))?.title).toBe('Music Lab')
  expect(pack_json_parse(JSON.stringify({ ...named, title: '' }))).toBeNull()
  expect(pack_json_parse(JSON.stringify({ ...named, title: 'x'.repeat(41) }))).toBeNull()
  expect(pack_json_parse(JSON.stringify({ ...named, title: 'two\nlines' }))).toBeNull()

  const listed = { ...design, title: 'Design Studio' }
  expect(list_parse(JSON.stringify({ packs: [listed] }))).toEqual([listed])
  expect(list_parse(JSON.stringify({ packs: [{ ...design, title: 7 }] }))).toBeNull()
})
