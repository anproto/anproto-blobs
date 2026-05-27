// The anproto-blobs kernel — see BLOBS.md §Library shape.
//
// Three operations: `put`, `get`, `has`. Two code paths inside `put`:
//   - Small fast path: input <= threshold and not a manifest itself
//     => store as a single chunk; returned hash IS sha256(input bytes).
//     Same wire shape as today's apds/anproto-git blobs.
//   - Manifest path: chunk via FastCDC, store each chunk under its
//     sha256, build a canonical-JSON manifest containing the chunk
//     list plus the whole-file sha256, store the manifest, return the
//     manifest's own hash.
//
// `get(hash)` looks the hash up in the local store. If the bytes parse
// as a valid v1 blob-manifest, it returns a ReadableStream that
// assembles chunks in order, validating each chunk's stored length
// against the manifest entry. Otherwise it returns the bytes as a
// single-chunk stream.
//
// Federation, transport, and source bridges (BLOBS.md §Source bridges,
// §Transport agnosticism) layer on top of this kernel — they replace
// the `null` branch of `db.get(hash)` with peer/source resolution and
// write the answer back into `db.put(...)` for the next read. The
// kernel itself is local-storage only.

import { cachekv } from './cachekv.js'
import { hashBytes } from './hash.js'
import { fastCDC, CHUNKER_ID } from './chunker.js'
import {
  stringifyManifest,
  parseManifest,
  looksLikeManifest,
} from './manifest.js'

const MANIFEST_THRESHOLD = 1 << 20  // 1 MiB; BLOBS.md §Resolved decisions #3

const toBytes = async (input) => {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (typeof input === 'string') return new TextEncoder().encode(input)
  // Anything Response can swallow: Blob, ReadableStream, FormData, etc.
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
} = {}) => {
  const db = storage ?? await cachekv(appId)

  const put = async (input) => {
    const bytes = await toBytes(input)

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
    const bytes = await db.get(hash)
    if (!bytes) return null

    const m = tryParseManifest(bytes)
    if (!m) return new Response(bytes).body

    let i = 0
    return new ReadableStream({
      // pull-on-demand keeps backpressure honest; the manifest's
      // chunk array is the program counter.
      async pull(c) {
        if (i >= m.chunks.length) { c.close(); return }
        const entry = m.chunks[i++]
        const cb = await db.get(entry.hash)
        if (!cb) {
          c.error(new Error(`anproto-blobs: missing chunk ${entry.hash}`))
          return
        }
        if (cb.length !== entry.size) {
          c.error(new Error(
            `anproto-blobs: chunk ${entry.hash} size ${cb.length} != manifest size ${entry.size}`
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
