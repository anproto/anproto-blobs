// The anproto-blobs kernel — see BLOBS.md §Library shape.
//
// Three operations: put, get, has. Two code paths inside put:
//   - Small fast path: input <= threshold and not a manifest itself
//     => store as a single chunk; returned hash IS sha256(input bytes).
//     Same wire shape as today's apds/anproto-git blobs.
//   - Manifest path: chunk via FastCDC, store each chunk under its
//     sha256, build a canonical-JSON manifest containing the chunk
//     list plus the whole-file sha256, store the manifest, return the
//     manifest's own hash.
//
// get(hash) checks the local store first. If not found and a transport
// is configured, it requests the hash from peers and waits for the
// response. On receiving a manifest it issues a batch want-list for
// all chunks, then streams them in order via a ReadableStream.
//
// Transport integration (BLOBS.md §Transport agnosticism):
//   - transport.onBlob: arriving bytes are hash-verified, stored, and
//     used to resolve any pending get() waiting for that hash.
//   - transport.onHash: if a peer wants a hash we hold, we send it.
//   - sendWantList (if available): chunks are requested in one batch
//     after the manifest is parsed.
//
// Size caps (BLOBS.md §Resolved decisions #7):
//   - put() rejects inputs > maxBlobSize.
//   - get() rejects fetches whose total would exceed maxFetchBudget.
//   Both default to 5 GB and are configurable at construction time.

import { cachekv } from './cachekv.js'
import { hashBytes } from './hash.js'
import { fastCDC, CHUNKER_ID } from './chunker.js'
import {
  stringifyManifest,
  parseManifest,
  looksLikeManifest,
} from './manifest.js'

const MANIFEST_THRESHOLD = 1 << 20           // 1 MiB; Resolved decision #3
const MAX_BLOB_BYTES = 5 * 1024 * 1024 * 1024 // 5 GB; Resolved decision #7
const FETCH_TIMEOUT_MS = 30_000

const toBytes = async (input) => {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (typeof input === 'string') return new TextEncoder().encode(input)
  return new Uint8Array(await new Response(input).arrayBuffer())
}

const tryParseManifest = (bytes) => {
  try {
    return parseManifest(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return null
  }
}

export const blobs = async ({
  appId = 'anproto-blobs',
  threshold = MANIFEST_THRESHOLD,
  storage,
  transport,
  maxBlobSize = MAX_BLOB_BYTES,
  maxFetchBudget = MAX_BLOB_BYTES,
  fetchTimeoutMs = FETCH_TIMEOUT_MS,
} = {}) => {
  const db = storage ?? await cachekv(appId)
  const pendingWants = new Map()  // hash -> [{ resolve, reject }, ...]

  if (transport) {
    // Serve requests from peers: if we have the hash, send bytes back.
    transport.onHash(async (hash, peerId) => {
      const bytes = await db.get(hash)
      if (bytes !== undefined) transport.sendBlob(bytes, peerId)
    })

    // Store arriving bytes and resolve any pending get() waiters.
    transport.onBlob(async (bytes) => {
      const hash = await hashBytes(bytes)
      await db.put(hash, bytes)
      const waiters = pendingWants.get(hash)
      if (waiters) {
        pendingWants.delete(hash)
        const copy = new Uint8Array(bytes)
        for (const { resolve } of waiters) resolve(copy)
      }
    })
  }

  // Returns bytes from local store, then from transport peers if needed.
  const fetchBytes = (hash) =>
    db.get(hash).then(local => {
      if (local !== undefined) return local
      if (!transport || transport.peers().length === 0) return null
      return new Promise((resolve, reject) => {
        const waiter = { resolve, reject }
        const list = pendingWants.get(hash) ?? []
        list.push(waiter)
        pendingWants.set(hash, list)
        transport.sendHash(hash)
        if (fetchTimeoutMs > 0) {
          setTimeout(() => {
            const cur = pendingWants.get(hash)
            if (!cur) return
            const idx = cur.indexOf(waiter)
            if (idx >= 0) cur.splice(idx, 1)
            if (cur.length === 0) pendingWants.delete(hash)
            reject(new Error(`anproto-blobs: timeout waiting for ${hash}`))
          }, fetchTimeoutMs)
        }
      })
    })

  const put = async (input) => {
    const bytes = await toBytes(input)

    if (bytes.length > maxBlobSize) {
      throw new RangeError(
        `anproto-blobs: input size ${bytes.length} exceeds maxBlobSize ${maxBlobSize}`
      )
    }

    if (bytes.length <= threshold && !looksLikeManifest(bytes)) {
      const hash = await hashBytes(bytes)
      await db.put(hash, bytes)
      return { hash, size: bytes.length }
    }

    const chunks = []
    for (const view of fastCDC(bytes)) {
      // Copy: subarray shares the input buffer; the store should own
      // an independent slice in case the caller mutates `input` later.
      const chunk = new Uint8Array(view)
      const h = await hashBytes(chunk)
      await db.put(h, chunk)
      chunks.push({ hash: h, size: chunk.length })
    }

    const manifestText = stringifyManifest({
      type: 'blob-manifest',
      version: 1,
      size: bytes.length,
      sha256: await hashBytes(bytes),
      chunker: CHUNKER_ID,
      chunks,
    })
    const manifestBytes = new TextEncoder().encode(manifestText)
    const manifestHash = await hashBytes(manifestBytes)
    await db.put(manifestHash, manifestBytes)
    return { hash: manifestHash, size: bytes.length }
  }

  const get = async (hash) => {
    const bytes = await fetchBytes(hash)
    if (!bytes) return null

    const m = tryParseManifest(bytes)

    if (!m) {
      if (bytes.length > maxFetchBudget) {
        throw new RangeError(
          `anproto-blobs: blob size ${bytes.length} exceeds maxFetchBudget`
        )
      }
      return new Response(bytes).body
    }

    if (m.size > maxFetchBudget) {
      throw new RangeError(
        `anproto-blobs: manifest size ${m.size} exceeds maxFetchBudget`
      )
    }

    // Pre-fetch: burst all chunk-wants at once so peers can pipeline
    // before we start pulling the stream (Resolved decision #6 setup).
    if (transport && transport.peers().length > 0) {
      const needed = m.chunks.map(c => c.hash)
      if (transport.sendWantList) {
        transport.sendWantList(needed)
      } else {
        for (const h of needed) transport.sendHash(h)
      }
    }

    let i = 0
    return new ReadableStream({
      async pull(c) {
        if (i >= m.chunks.length) { c.close(); return }
        const entry = m.chunks[i++]
        const cb = await fetchBytes(entry.hash)
        if (!cb) {
          c.error(new Error(`anproto-blobs: missing chunk ${entry.hash}`))
          return
        }
        if (cb.length !== entry.size) {
          c.error(new Error(
            `anproto-blobs: chunk ${entry.hash} size ${cb.length} != declared ${entry.size}`
          ))
          return
        }
        c.enqueue(cb)
      },
    })
  }

  const has = async (hash) => db.has(hash)

  return { put, get, has }
}
