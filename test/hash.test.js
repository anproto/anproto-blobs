import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hashBytes } from '../hash.js'

test('hashBytes: empty input', async () => {
  // sha256("") = e3b0c442... -> base64 = 47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=
  const h = await hashBytes(new Uint8Array(0))
  assert.equal(h, '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=')
  assert.equal(h.length, 44)
})

test('hashBytes: "abc"', async () => {
  // sha256("abc") = ba7816bf... base64 = ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=
  const h = await hashBytes(new TextEncoder().encode('abc'))
  assert.equal(h, 'ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=')
})

test('hashBytes: rejects non-Uint8Array', async () => {
  await assert.rejects(() => hashBytes('abc'), /Uint8Array/)
  await assert.rejects(() => hashBytes(new ArrayBuffer(8)), /Uint8Array/)
})

test('hashBytes: deterministic', async () => {
  const bytes = new Uint8Array(1024)
  for (let i = 0; i < bytes.length; i++) bytes[i] = i & 0xff
  const a = await hashBytes(bytes)
  const b = await hashBytes(bytes)
  assert.equal(a, b)
  assert.equal(a.length, 44)
})
