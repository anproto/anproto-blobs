// Regression tests against the frozen test vectors.
//
// These vectors are the inter-implementation contract — any port (Go,
// Rust, Python, etc.) of anproto-blobs MUST reproduce both files
// byte-for-byte. If a change in this repo intentionally moves the
// vectors (because the spec itself changed), regenerate them and bump
// the chunker identifier (`fastcdc-...-v2`) or manifest `version` per
// BLOBS.md §Spec vs. implementation.
//
// See test/jcs-vectors.json and test/fastcdc-vectors.json.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { stringifyManifest } from '../manifest.js'
import { hashBytes } from '../hash.js'
import { fastCDC, GEAR } from '../chunker.js'

const here = dirname(fileURLToPath(import.meta.url))
const loadVectors = async (name) =>
  JSON.parse(await readFile(join(here, name), 'utf8'))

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

const synth = (len, seed) => {
  const out = new Uint8Array(len)
  const r = prng(seed)
  for (let i = 0; i < len; i++) out[i] = r()
  return out
}

const materializeInput = (vec) => {
  const m = vec.name.match(/(\d+) (KiB|MiB) constant 0x([0-9A-Fa-f]+)/)
  if (m) {
    const n = parseInt(m[1], 10) * (m[2] === 'KiB' ? 1024 : 1024 * 1024)
    return new Uint8Array(n).fill(parseInt(m[3], 16))
  }
  const sm = vec.name.match(/(\d+) (KiB|MiB) SplitMix32 seed (\d+)/)
  if (sm) {
    const n = parseInt(sm[1], 10) * (sm[2] === 'KiB' ? 1024 : 1024 * 1024)
    return synth(n, parseInt(sm[3], 10))
  }
  throw new Error(`unknown test-vector input recipe: ${vec.name}`)
}

test('JCS vectors round-trip canonical output and manifest hash', async () => {
  const { vectors } = await loadVectors('jcs-vectors.json')
  for (const v of vectors) {
    const canonical = stringifyManifest(v.input)
    assert.equal(canonical, v.canonical, `canonical bytes differ for: ${v.name}`)
    const hash = await hashBytes(new TextEncoder().encode(canonical))
    assert.equal(hash, v.manifestHashBase64, `manifest hash differs for: ${v.name}`)
  }
})

test('FastCDC vectors reproduce gear table and chunk boundaries', async () => {
  const v = await loadVectors('fastcdc-vectors.json')
  const gearHash = await hashBytes(new Uint8Array(GEAR.buffer.slice()))
  assert.equal(gearHash, v.gearTableSha256,
    'gear table contents drifted from frozen vector')

  for (const c of v.vectors) {
    const input = materializeInput(c)
    assert.equal(input.length, c.inputLength)
    assert.equal(await hashBytes(input), c.inputSha256,
      `input sha256 differs for: ${c.name}`)
    const chunks = [...fastCDC(input)]
    assert.equal(chunks.length, c.chunkCount, `chunk count differs for: ${c.name}`)
    for (let i = 0; i < chunks.length; i++) {
      assert.equal(chunks[i].length, c.chunks[i].size,
        `chunk ${i} size differs for: ${c.name}`)
      const h = await hashBytes(new Uint8Array(chunks[i]))
      assert.equal(h, c.chunks[i].sha256,
        `chunk ${i} sha256 differs for: ${c.name}`)
    }
  }
})
