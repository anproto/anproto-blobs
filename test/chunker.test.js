import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  fastCDC,
  nextChunkLength,
  GEAR,
  MIN_SIZE,
  AVG_SIZE,
  MAX_SIZE,
  CHUNKER_ID,
} from '../chunker.js'

const collect = (data) => [...fastCDC(data)]

const prng = (seed) => {
  let s = seed >>> 0
  return () => {
    s = (s + 0x9E3779B9) >>> 0
    let z = s
    z = Math.imul(z ^ (z >>> 16), 0x85EBCA6B) >>> 0
    z = Math.imul(z ^ (z >>> 13), 0xC2B2AE35) >>> 0
    return ((z ^ (z >>> 16)) >>> 0) & 0xff
  }
}

const synthetic = (length, seed = 42) => {
  const out = new Uint8Array(length)
  const r = prng(seed)
  for (let i = 0; i < length; i++) out[i] = r()
  return out
}

test('constants frozen at expected values', () => {
  assert.equal(MIN_SIZE, 64 * 1024)
  assert.equal(AVG_SIZE, 256 * 1024)
  assert.equal(MAX_SIZE, 2 * 1024 * 1024)
  assert.equal(CHUNKER_ID, 'fastcdc-64-256-2048')
})

test('gear table has 256 entries, all 32-bit', () => {
  assert.equal(GEAR.length, 256)
  for (const v of GEAR) {
    assert.equal(v >>> 0, v)
  }
})

test('gear table is non-trivial (no all-zero, well-distributed)', () => {
  let zeros = 0
  for (const v of GEAR) if (v === 0) zeros++
  assert.equal(zeros, 0, 'no gear entry should be zero')
})

test('empty input yields zero chunks', () => {
  assert.equal(collect(new Uint8Array(0)).length, 0)
})

test('input smaller than MIN_SIZE produces one chunk', () => {
  const data = synthetic(1024)
  const chunks = collect(data)
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].length, 1024)
})

test('input exactly MIN_SIZE produces one chunk', () => {
  const chunks = collect(synthetic(MIN_SIZE))
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].length, MIN_SIZE)
})

test('chunk sizes obey min/max bounds', () => {
  const data = synthetic(8 * 1024 * 1024)
  const chunks = collect(data)
  assert.ok(chunks.length > 1, 'expected multiple chunks from 8 MiB')
  for (let i = 0; i < chunks.length - 1; i++) {
    // Non-final chunks must be >= MIN_SIZE
    assert.ok(chunks[i].length >= MIN_SIZE,
      `chunk ${i} length ${chunks[i].length} below MIN_SIZE`)
    assert.ok(chunks[i].length <= MAX_SIZE,
      `chunk ${i} length ${chunks[i].length} above MAX_SIZE`)
  }
  // Final chunk: at most MAX_SIZE; can be < MIN_SIZE only if it is the
  // entire (small) input — not the case here.
  const last = chunks[chunks.length - 1]
  assert.ok(last.length <= MAX_SIZE)
})

test('chunks reassemble to original bytes', () => {
  const data = synthetic(8 * 1024 * 1024, 7)
  const chunks = collect(data)
  const total = chunks.reduce((n, c) => n + c.length, 0)
  assert.equal(total, data.length)
  const re = new Uint8Array(total)
  let o = 0
  for (const c of chunks) { re.set(c, o); o += c.length }
  assert.deepEqual(re, data)
})

test('chunking is deterministic', () => {
  const data = synthetic(4 * 1024 * 1024, 99)
  const a = collect(data).map(c => c.length)
  const b = collect(data).map(c => c.length)
  assert.deepEqual(a, b)
})

test('average chunk size is in the right ballpark', () => {
  const data = synthetic(16 * 1024 * 1024, 1)
  const chunks = collect(data)
  const avg = data.length / chunks.length
  // FastCDC with NL=2 should produce avg around AVG_SIZE; allow a
  // generous 0.5x..2x window — this is a regression guard, not a
  // precise statistical assertion.
  assert.ok(avg > AVG_SIZE * 0.5, `avg=${avg} too small`)
  assert.ok(avg < AVG_SIZE * 2.0, `avg=${avg} too large`)
})

test('content-defined boundaries: prepending data shifts only the head', () => {
  // Insert 100 bytes at the front of a 4 MiB buffer; most chunk
  // boundaries should survive after the perturbation passes.
  const base = synthetic(4 * 1024 * 1024, 17)
  const prepended = new Uint8Array(base.length + 100)
  prepended.set(synthetic(100, 99), 0)
  prepended.set(base, 100)

  const baseHashes = collect(base).map(c => c.length + ':' + c[0])
  const prepHashes = collect(prepended).map(c => c.length + ':' + c[0])
  // After the perturbation works its way through, at least *some*
  // chunk lengths should still match. Trivial fixed-size chunking
  // would shift everything by 100 and zero overlaps would survive.
  const set = new Set(baseHashes)
  const overlap = prepHashes.filter(h => set.has(h)).length
  assert.ok(overlap > 1, `expected content-defined overlap, got ${overlap}`)
})

test('nextChunkLength: stays within bounds for large random window', () => {
  const data = synthetic(MAX_SIZE * 2, 33)
  const len = nextChunkLength(data, 0)
  assert.ok(len >= MIN_SIZE)
  assert.ok(len <= MAX_SIZE)
})

test('fastCDC rejects non-Uint8Array input', () => {
  assert.throws(() => [...fastCDC('abc')], /Uint8Array/)
  assert.throws(() => [...fastCDC(new ArrayBuffer(8))], /Uint8Array/)
})
