// Certificates for the tests, made by openssl when a test asks, in a fresh temporary folder:
// self-signed, for a made-up name, valid for a hundred years from now. None is kept in the
// repository: no certificate or private key is ever checked in.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type TestPair = { readonly cert: string; readonly key: string }

export function test_pair(name: string): TestPair {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-test-pair-'))
  const cert_file = path.join(dir, 'pair.crt')
  const key_file = path.join(dir, 'pair.key')

  try {
    const made = Bun.spawnSync(
      [
        'openssl',
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-keyout',
        key_file,
        '-out',
        cert_file,
        '-subj',
        `/CN=${name}`,
        '-addext',
        `subjectAltName=DNS:${name}`,
        '-days',
        '36500',
      ],
      { stdout: 'ignore', stderr: 'pipe' },
    )

    if (made.exitCode !== 0) throw new Error(`openssl failed: ${made.stderr.toString()}`)

    return { cert: fs.readFileSync(cert_file, 'utf8'), key: fs.readFileSync(key_file, 'utf8') }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
