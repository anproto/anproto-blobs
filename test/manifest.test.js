import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  stringifyManifest,
  parseManifest,
  validateManifest,
  looksLikeManifest,
} from '../manifest.js'

const validManifest = () => ({
  type: 'blob-manifest',
  version: 1,
  size: 445886,
  sha256: 'XyZ0123456789abcdefghijklmnopqrstuvwxyzABCD=',
  chunker: 'fastcdc-64-256-2048',
  chunks: [
    { hash: 'AbC0123456789abcdefghijklmnopqrstuvwxyzABCD=', size: 183742 },
    { hash: 'DeF0123456789abcdefghijklmnopqrstuvwxyzABCD=', size: 262144 },
  ],
})

test('stringifyManifest: keys sorted, no whitespace', () => {
  const s = stringifyManifest(validManifest())
  // Top-level key order must be lex-sorted; inspect the outer object's
  // key sequence by walking only depth-1 keys.
  const topLevelKeys = []
  let depth = 0
  let inString = false
  let escape = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (escape) { escape = false; continue }
    if (inString) {
      if (ch === '\\') escape = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      if (depth === 1) {
        const end = s.indexOf('"', i + 1)
        if (s[end + 1] === ':') topLevelKeys.push(s.slice(i + 1, end))
      }
      inString = true
      continue
    }
    if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') depth--
  }
  assert.deepEqual(topLevelKeys, ['chunker', 'chunks', 'sha256', 'size', 'type', 'version'])
  assert.equal(s.includes(' '), false)
  assert.equal(s.includes('\n'), false)
})

test('stringifyManifest: byte-identical regardless of input key order', () => {
  const m = validManifest()
  const reorder = { chunks: m.chunks, version: m.version, size: m.size, type: m.type, sha256: m.sha256, chunker: m.chunker }
  assert.equal(stringifyManifest(m), stringifyManifest(reorder))
})

test('stringifyManifest: rejects non-integer numbers', () => {
  assert.throws(() => stringifyManifest({ x: 1.5 }), /non-integer/)
  assert.throws(() => stringifyManifest({ x: NaN }), /non-finite/)
  assert.throws(() => stringifyManifest({ x: Infinity }), /non-finite/)
})

test('parseManifest: round-trip', () => {
  const m = validManifest()
  const s = stringifyManifest(m)
  const parsed = parseManifest(s)
  assert.deepEqual(parsed, m)
})

test('validateManifest: rejects wrong type', () => {
  const m = validManifest(); m.type = 'something-else'
  assert.throws(() => validateManifest(m), /blob-manifest/)
})

test('validateManifest: rejects unsupported version', () => {
  const m = validManifest(); m.version = 2
  assert.throws(() => validateManifest(m), /version/)
})

test('validateManifest: rejects size mismatch with chunk sum', () => {
  const m = validManifest(); m.size = 999
  assert.throws(() => validateManifest(m), /sum of chunk sizes/)
})

test('validateManifest: rejects short hash', () => {
  const m = validManifest(); m.sha256 = 'tooShort'
  assert.throws(() => validateManifest(m), /sha256/)
})

test('validateManifest: rejects unknown chunker', () => {
  const m = validManifest(); m.chunker = 'fastcdc-other'
  assert.throws(() => validateManifest(m), /chunker/)
})

test('validateManifest: requires exactly one of chunks or derivedFrom', () => {
  const a = validManifest(); delete a.chunks
  assert.throws(() => validateManifest(a), /chunks or derivedFrom/)
  const b = validManifest()
  b.derivedFrom = { source: 'X'.repeat(44), op: 'Y'.repeat(44) }
  assert.throws(() => validateManifest(b), /chunks or derivedFrom/)
})

test('validateManifest: accepts derivedFrom (no chunks)', () => {
  const m = {
    type: 'blob-manifest',
    version: 1,
    size: 1024,
    sha256: 'X'.repeat(44),
    chunker: 'fastcdc-64-256-2048',
    derivedFrom: { source: 'A'.repeat(44), op: 'B'.repeat(44), params: { w: 256 } },
  }
  assert.equal(validateManifest(m), m)
})

test('looksLikeManifest: true for real manifest bytes', () => {
  const s = stringifyManifest(validManifest())
  assert.equal(looksLikeManifest(new TextEncoder().encode(s)), true)
})

test('looksLikeManifest: false for random bytes', () => {
  assert.equal(looksLikeManifest(new TextEncoder().encode('hello world')), false)
  assert.equal(looksLikeManifest(new Uint8Array([0, 1, 2, 3])), false)
})

test('looksLikeManifest: false for JSON that is not a manifest', () => {
  assert.equal(looksLikeManifest(new TextEncoder().encode('{"hello":"world"}')), false)
  assert.equal(looksLikeManifest(new TextEncoder().encode('{"type":"post","body":"hi"}')), false)
})
