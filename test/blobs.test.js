import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blobs } from '../blobs.js'
import { memkv } from '../memkv.js'
import { hashBytes } from '../hash.js'
import { parseManifest, stringifyManifest } from '../manifest.js'

const drain = async (stream) => {
  const reader = stream.getReader()
  const parts = []
  let total = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    parts.push(value)
    total += value.length
  }
  const out = new Uint8Array(total)
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

const makeStore = async () => blobs({ storage: await memkv() })

test('small blob: hash IS sha256(file); no manifest stored', async () => {
  const store = await makeStore()
  const bytes = new TextEncoder().encode('hello world')
  const { hash, size } = await store.put(bytes)

  assert.equal(size, bytes.length)
  assert.equal(hash, await hashBytes(bytes))

  const got = await drain(await store.get(hash))
  assert.deepEqual(got, bytes)
})

test('get returns null for unknown hash', async () => {
  const store = await makeStore()
  const res = await store.get('A'.repeat(44))
  assert.equal(res, null)
})

test('has() reports stored/not-stored', async () => {
  const store = await makeStore()
  const bytes = new TextEncoder().encode('hi')
  const { hash } = await store.put(bytes)
  assert.equal(await store.has(hash), true)
  assert.equal(await store.has('Z'.repeat(44)), false)
})

test('large blob: manifest path round-trips', async () => {
  const store = await makeStore()
  // 4 MiB of pseudo-random bytes
  const bytes = new Uint8Array(4 * 1024 * 1024)
  let s = 1234567 >>> 0
  for (let i = 0; i < bytes.length; i++) {
    s = (s + 0x9E3779B9) >>> 0
    bytes[i] = (Math.imul(s ^ (s >>> 16), 0x85EBCA6B) >>> 0) & 0xff
  }

  const { hash, size } = await store.put(bytes)
  assert.equal(size, bytes.length)
  assert.notEqual(hash, await hashBytes(bytes),
    'large blob: returned hash should be the manifest hash, not the file hash')

  // The bytes stored under `hash` should be a manifest.
  const got = await drain(await store.get(hash))
  assert.deepEqual(got, bytes, 'reassembled bytes match original')
})

test('manifest sha256 field equals sha256(file)', async () => {
  const store = await makeStore()
  const kv = await memkv()
  const storeWithKv = await blobs({ storage: kv })

  const bytes = new Uint8Array(2 * 1024 * 1024).fill(0xAB)
  // Constant bytes only produce one chunk above MIN_SIZE since the
  // rolling hash never finds a cut point; still goes through the
  // manifest path because length > threshold.
  const { hash } = await storeWithKv.put(bytes)
  const raw = await kv.get(hash)
  const manifest = parseManifest(new TextDecoder().decode(raw))
  assert.equal(manifest.sha256, await hashBytes(bytes))
  assert.equal(manifest.size, bytes.length)
})

test('threshold is honored: 1 MiB input boundary', async () => {
  const store = await makeStore()
  const oneMiB = new Uint8Array(1 << 20).fill(0x7F)
  const overOneMiB = new Uint8Array((1 << 20) + 1).fill(0x7F)

  const a = await store.put(oneMiB)
  const b = await store.put(overOneMiB)

  // Exactly 1 MiB: fast path, hash == sha256(bytes)
  assert.equal(a.hash, await hashBytes(oneMiB))
  // 1 MiB + 1: manifest path, hash != sha256(bytes)
  assert.notEqual(b.hash, await hashBytes(overOneMiB))
})

test('small file that happens to BE a manifest is wrapped (resolved decision #18)', async () => {
  const store = await makeStore()
  const inner = stringifyManifest({
    type: 'blob-manifest',
    version: 1,
    size: 4,
    sha256: 'A'.repeat(44),
    chunker: 'fastcdc-64-256-2048',
    chunks: [{ hash: 'B'.repeat(44), size: 4 }],
  })
  const bytes = new TextEncoder().encode(inner)
  assert.ok(bytes.length < (1 << 20), 'precondition: input is below threshold')

  const { hash } = await store.put(bytes)
  // hash MUST NOT equal sha256(bytes) — we should have taken the
  // manifest path to disambiguate, so the returned hash is a wrapper
  // manifest's hash.
  assert.notEqual(hash, await hashBytes(bytes),
    'manifest-looking input must be wrapped, not stored raw')

  // And round-trip should give us back the original bytes.
  const got = await drain(await store.get(hash))
  assert.deepEqual(got, bytes)
})

test('get errors on missing chunk in manifest', async () => {
  const kv = await memkv()
  const store = await blobs({ storage: kv })
  const bytes = new Uint8Array(2 * 1024 * 1024).fill(0x11)
  const { hash } = await store.put(bytes)
  const manifest = parseManifest(new TextDecoder().decode(await kv.get(hash)))
  // Delete one chunk to simulate corruption / missing data.
  await kv.rm(manifest.chunks[0].hash)

  const stream = await store.get(hash)
  await assert.rejects(() => drain(stream), /missing chunk/)
})

test('get errors when a chunk is the wrong size', async () => {
  const kv = await memkv()
  const store = await blobs({ storage: kv })
  const bytes = new Uint8Array(2 * 1024 * 1024).fill(0x22)
  const { hash } = await store.put(bytes)
  const manifest = parseManifest(new TextDecoder().decode(await kv.get(hash)))
  // Overwrite a chunk with a different-length payload under the same key.
  await kv.put(manifest.chunks[0].hash, new Uint8Array(7))

  const stream = await store.get(hash)
  await assert.rejects(() => drain(stream), /size/)
})

test('accepts ArrayBuffer and string inputs', async () => {
  const store = await makeStore()
  const a = await store.put(new TextEncoder().encode('plain').buffer)
  const b = await store.put('plain')
  const c = await store.put(new TextEncoder().encode('plain'))
  assert.equal(a.hash, b.hash)
  assert.equal(b.hash, c.hash)
})
