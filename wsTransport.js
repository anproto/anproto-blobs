// WebSocket transport adapter for anproto-blobs.
//
// Wire framing (BLOBS.md §Resolved decisions #5):
//   text frame  = bhash  — 44-char hash OR a JSON envelope (see below)
//   binary frame = bbytes — raw Uint8Array (chunk or manifest bytes)
//
// JSON envelope (text frame, for batched wants):
//   { "type": "bwantlist", "hashes": ["<h1>", "<h2>", ...] }
//   { "type": "bhaveset",  "hashes": ["<h1>", "<h2>", ...] }
//   Other "type" values are silently ignored (forward compat).
//
// On receiving a text frame: if it is exactly 44 chars, treat it as a
// plain bhash; otherwise JSON.parse and dispatch by "type".
//
// Usage:
//   const t = wsTransport()
//   t.addPeer('alice', aliceWebSocket)  // register an open WS
//   t.onHash((hash, peerId) => { ... }) // someone wants/has a hash
//   t.onBlob((bytes, peerId) => { ... }) // bytes arrived
//   t.sendHash(hash)                   // broadcast want to all peers
//   t.sendBlob(bytes, 'alice')         // send bytes to one peer
//   t.sendWantList(['h1','h2'])        // batch want to all peers
//
// Implements the transport adapter contract from BLOBS.md:
//   { sendHash, sendBlob, onHash, onBlob, peers }
// Plus: addPeer, removePeer, sendWantList, sendHaveSet.

export const wsTransport = () => {
  const sockets = new Map()    // peerId -> WebSocket
  const hashHandlers = []
  const blobHandlers = []

  const deliverText = (text, peerId) => {
    if (text.length === 44) {
      for (const h of hashHandlers) h(text, peerId)
      return
    }
    let msg
    try { msg = JSON.parse(text) } catch { return }
    if (!msg || typeof msg.type !== 'string') return
    if (msg.type === 'bwantlist' || msg.type === 'bhaveset') {
      if (!Array.isArray(msg.hashes)) return
      for (const hash of msg.hashes) {
        if (typeof hash === 'string' && hash.length === 44) {
          for (const h of hashHandlers) h(hash, peerId)
        }
      }
    }
    // Unknown types: forward-compat ignore.
  }

  const deliverBinary = (data, peerId) => {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
    for (const h of blobHandlers) h(bytes, peerId)
  }

  const addPeer = (peerId, ws) => {
    ws.binaryType = 'arraybuffer'
    sockets.set(peerId, ws)
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data === 'string') {
        deliverText(ev.data, peerId)
      } else {
        deliverBinary(ev.data, peerId)
      }
    })
    ws.addEventListener('close', () => { sockets.delete(peerId) })
    ws.addEventListener('error', () => { sockets.delete(peerId) })
  }

  const removePeer = (peerId) => {
    const ws = sockets.get(peerId)
    if (!ws) return
    sockets.delete(peerId)
    if (ws.readyState === 1 /* OPEN */) ws.close()
  }

  const send = (ws, data) => {
    if (ws.readyState === 1) ws.send(data)
  }

  const sendHash = (hash, peerId) => {
    if (peerId !== undefined) {
      const ws = sockets.get(peerId)
      if (ws) send(ws, hash)
    } else {
      for (const ws of sockets.values()) send(ws, hash)
    }
  }

  const sendBlob = (bytes, peerId) => {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
    if (peerId !== undefined) {
      const ws = sockets.get(peerId)
      if (ws) send(ws, data)
    } else {
      for (const ws of sockets.values()) send(ws, data)
    }
  }

  const sendEnvelope = (obj, peerId) => {
    const text = JSON.stringify(obj)
    if (peerId !== undefined) {
      const ws = sockets.get(peerId)
      if (ws) send(ws, text)
    } else {
      for (const ws of sockets.values()) send(ws, text)
    }
  }

  const sendWantList = (hashes, peerId) =>
    sendEnvelope({ type: 'bwantlist', hashes }, peerId)

  const sendHaveSet = (hashes, peerId) =>
    sendEnvelope({ type: 'bhaveset', hashes }, peerId)

  const onHash = (handler) => { hashHandlers.push(handler) }
  const onBlob = (handler) => { blobHandlers.push(handler) }
  const peers  = () => [...sockets.keys()]

  return {
    addPeer, removePeer,
    sendHash, sendBlob,
    sendWantList, sendHaveSet,
    onHash, onBlob, peers,
  }
}
