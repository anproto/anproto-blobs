// Integration tests: two blobs stores connected by a memTransportPair.
// Verifies that get() on the B-side fetches from the A-side when the
// B-side local store is empty, for both small blobs and large
// (manifest-path) blobs.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blobs } from '../blobs.js'
import { memkv } from '../memkv.js'
import { memTransportPair } from '../memTransport.js'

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

const makePair = async () => {
  const [tA, tB] = memTransportPair()
  const kvA = await memkv()
  const kvB = await memkv()
  const storeA = await blobs({ storage: kvA, transport: tA, fetchTimeoutMs: 2000 })
  const storeB = await blobs({ storage: kvB, transport: tB, fetchTimeoutMs: 2000 })
  return { storeA, storeB, kvA, kvB }
}

test('peer fetch: small blob flows from A to B', async () => {
  const { storeA, storeB, kvB } = await makePair()
  const bytes = new TextEncoder().encode('hello from peer A')
  const { hash } = await storeA.put(bytes)

  assert.equal(await kvB.has(hash), false)
  const got = await drain(await storeB.get(hash))
  assert.deepEqual(got, bytes)
  assert.equal(await kvB.has(hash), true)
})

test('peer fetch: B caches blob after receiving it', async () => {
  const { storeA, storeB, kvB } = await makePair()
  const bytes = new TextEncoder().encode('cached on B')
  const { hash } = await storeA.put(bytes)

  await drain(await storeB.get(hash))
  // Second get should be served locally; no transport involved.
  const got2 = await drain(await storeB.get(hash))
  assert.deepEqual(got2, bytes)
})

test('peer fetch: large blob (manifest path) flows from A to B', async () => {
  const { storeA, storeB } = await makePair()
  // 3 MiB of data — goes through the manifest path.
  const bytes = new Uint8Array(3 * 1024 * 1024)
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7 + 13) & 0xff
  const { hash } = await storeA.put(bytes)

  const got = await drain(await storeB.get(hash))
  assert.deepEqual(got, bytes)
})

test('peer fetch: get rejects with timeout when hash is unknown to both sides', async () => {
  // When peers exist but none has the hash, get() times out rather
  // than returning null — "definitely unavailable" is indistinguishable
  // from "not yet available" in a live network.
  const [tA, tB] = memTransportPair()
  const storeB = await blobs({
    storage: await memkv(),
    transport: tB,
    fetchTimeoutMs: 50,
  })
  await blobs({ storage: await memkv(), transport: tA })  // peer A exists but holds nothing
  await assert.rejects(() => storeB.get('Z'.repeat(44)), /timeout/)
})

test('peer fetch: bidirectional — B can serve A too', async () => {
  const { storeA, storeB } = await makePair()
  const bytes = new TextEncoder().encode('stored on B, fetched by A')
  const { hash } = await storeB.put(bytes)
  const got = await drain(await storeA.get(hash))
  assert.deepEqual(got, bytes)
})

test('peer fetch: multiple concurrent gets on same hash deduplicate', async () => {
  const { storeA, storeB } = await makePair()
  const bytes = new TextEncoder().encode('race')
  const { hash } = await storeA.put(bytes)
  // Start two gets simultaneously.
  const [streamX, streamY] = await Promise.all([
    storeB.get(hash),
    storeB.get(hash),
  ])
  const [gotX, gotY] = await Promise.all([drain(streamX), drain(streamY)])
  assert.deepEqual(gotX, bytes)
  assert.deepEqual(gotY, bytes)
})

test('size cap: put rejects inputs exceeding maxBlobSize', async () => {
  const store = await blobs({
    storage: await memkv(),
    maxBlobSize: 100,
  })
  await assert.rejects(
    () => store.put(new Uint8Array(101).fill(1)),
    /maxBlobSize/
  )
})

test('size cap: get rejects single blobs exceeding maxFetchBudget', async () => {
  const kv = await memkv()
  const storeW = await blobs({ storage: kv })
  const bytes = new Uint8Array(500).fill(2)
  const { hash } = await storeW.put(bytes)

  const storeR = await blobs({ storage: kv, maxFetchBudget: 100 })
  await assert.rejects(
    () => storeR.get(hash),
    /maxFetchBudget/
  )
})

test('size cap: get rejects manifests whose total size exceeds maxFetchBudget', async () => {
  const kv = await memkv()
  const storeW = await blobs({ storage: kv })
  // 2 MiB — goes through the manifest path.
  const bytes = new Uint8Array(2 * 1024 * 1024).fill(0xAA)
  const { hash } = await storeW.put(bytes)

  const storeR = await blobs({ storage: kv, maxFetchBudget: 1024 })
  await assert.rejects(
    () => storeR.get(hash),
    /maxFetchBudget/
  )
})

test('timeout: fetch returns error when no peer delivers', async () => {
  // storeB has no transport peer; configure short timeout.
  const [, tB] = memTransportPair()
  // Override peers() to claim there is a peer so fetchBytes tries.
  const tBWithPeer = { ...tB, peers: () => ['ghost'] }
  const storeB = await blobs({
    storage: await memkv(),
    transport: tBWithPeer,
    fetchTimeoutMs: 50,
  })
  // Nobody will ever respond.
  await assert.rejects(
    () => storeB.get('F'.repeat(44)),
    /timeout/
  )
})
