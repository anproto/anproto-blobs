// Tests for wsTransport using mock WebSocket objects.
// The mock matches the subset of the WS API used by wsTransport:
//   .binaryType, .readyState, .send(), .addEventListener().
// No real network involved.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { wsTransport } from '../wsTransport.js'

const OPEN = 1

const makeMockSocket = () => {
  const handlers = { message: [], close: [], error: [] }
  const sent = []
  return {
    binaryType: 'blob',
    readyState: OPEN,
    sent,
    addEventListener(event, fn) { (handlers[event] ?? (handlers[event] = [])).push(fn) },
    send(data) { sent.push(data) },
    close() {},
    // Test helpers
    _emit(event, payload) {
      for (const fn of handlers[event] ?? []) fn(payload)
    },
  }
}

test('addPeer sets binaryType to arraybuffer', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  t.addPeer('alice', ws)
  assert.equal(ws.binaryType, 'arraybuffer')
})

test('peers() reflects added/removed peers', () => {
  const t = wsTransport()
  assert.deepEqual(t.peers(), [])
  const ws = makeMockSocket()
  t.addPeer('alice', ws)
  assert.deepEqual(t.peers(), ['alice'])
  t.removePeer('alice')
  assert.deepEqual(t.peers(), [])
})

test('incoming text frame (44-char hash) fires onHash', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  t.addPeer('alice', ws)
  const received = []
  t.onHash((hash, peer) => received.push({ hash, peer }))
  ws._emit('message', { data: 'a'.repeat(44) })
  assert.equal(received.length, 1)
  assert.equal(received[0].hash, 'a'.repeat(44))
  assert.equal(received[0].peer, 'alice')
})

test('incoming text frame (bwantlist JSON) fires onHash per hash', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  t.addPeer('bob', ws)
  const received = []
  t.onHash((hash) => received.push(hash))
  ws._emit('message', {
    data: JSON.stringify({ type: 'bwantlist', hashes: ['a'.repeat(44), 'b'.repeat(44)] }),
  })
  assert.deepEqual(received, ['a'.repeat(44), 'b'.repeat(44)])
})

test('incoming text frame (bhaveset JSON) fires onHash per hash', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  t.addPeer('bob', ws)
  const received = []
  t.onHash((hash) => received.push(hash))
  ws._emit('message', {
    data: JSON.stringify({ type: 'bhaveset', hashes: ['c'.repeat(44)] }),
  })
  assert.deepEqual(received, ['c'.repeat(44)])
})

test('unknown JSON type is silently ignored', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  t.addPeer('x', ws)
  const received = []
  t.onHash((hash) => received.push(hash))
  ws._emit('message', { data: JSON.stringify({ type: 'unknown', hashes: ['a'.repeat(44)] }) })
  assert.equal(received.length, 0)
})

test('incoming binary frame fires onBlob', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  t.addPeer('carol', ws)
  const received = []
  t.onBlob((bytes, peer) => received.push({ bytes, peer }))
  const ab = new Uint8Array([1, 2, 3]).buffer
  ws._emit('message', { data: ab })
  assert.equal(received.length, 1)
  assert.deepEqual(received[0].bytes, new Uint8Array([1, 2, 3]))
  assert.equal(received[0].peer, 'carol')
})

test('sendHash sends text to specific peer', () => {
  const t = wsTransport()
  const ws1 = makeMockSocket()
  const ws2 = makeMockSocket()
  t.addPeer('p1', ws1)
  t.addPeer('p2', ws2)
  t.sendHash('x'.repeat(44), 'p1')
  assert.deepEqual(ws1.sent, ['x'.repeat(44)])
  assert.deepEqual(ws2.sent, [])
})

test('sendHash without peerId broadcasts to all', () => {
  const t = wsTransport()
  const ws1 = makeMockSocket()
  const ws2 = makeMockSocket()
  t.addPeer('p1', ws1)
  t.addPeer('p2', ws2)
  t.sendHash('y'.repeat(44))
  assert.equal(ws1.sent.length, 1)
  assert.equal(ws2.sent.length, 1)
})

test('sendBlob sends ArrayBuffer to specific peer', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  t.addPeer('p', ws)
  const bytes = new Uint8Array([9, 8, 7])
  t.sendBlob(bytes, 'p')
  assert.equal(ws.sent.length, 1)
  assert.deepEqual(ws.sent[0], bytes)
})

test('sendWantList sends JSON envelope with bwantlist type', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  t.addPeer('p', ws)
  const hashes = ['a'.repeat(44), 'b'.repeat(44)]
  t.sendWantList(hashes)
  assert.equal(ws.sent.length, 1)
  const msg = JSON.parse(ws.sent[0])
  assert.equal(msg.type, 'bwantlist')
  assert.deepEqual(msg.hashes, hashes)
})

test('sendHaveSet sends JSON envelope with bhaveset type', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  t.addPeer('p', ws)
  t.sendHaveSet(['z'.repeat(44)])
  const msg = JSON.parse(ws.sent[0])
  assert.equal(msg.type, 'bhaveset')
})

test('peer removal on close event', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  t.addPeer('gone', ws)
  assert.deepEqual(t.peers(), ['gone'])
  ws._emit('close', {})
  assert.deepEqual(t.peers(), [])
})

test('skip send on non-OPEN socket', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  ws.readyState = 3  // CLOSED
  t.addPeer('p', ws)
  t.sendHash('x'.repeat(44), 'p')
  assert.deepEqual(ws.sent, [])
})

test('malformed JSON text frame is ignored', () => {
  const t = wsTransport()
  const ws = makeMockSocket()
  t.addPeer('p', ws)
  const received = []
  t.onHash((h) => received.push(h))
  ws._emit('message', { data: '{bad json}' })
  assert.equal(received.length, 0)
})
