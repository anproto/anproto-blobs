// In-memory transport pair for tests and two-process-in-one-process setups.
//
// Returns two transport objects wired together: bytes sent by A are
// received by B and vice versa. Delivery is async (via queueMicrotask)
// so the caller's event-loop ordering matches a real network.
//
// Same interface as wsTransport: sendHash, sendBlob, sendWantList,
// onHash, onBlob, peers. addPeer/removePeer are not provided — the
// pair is permanently connected at construction time.
//
// Usage:
//   const [tA, tB] = memTransportPair()
//   const storeA = await blobs({ storage: kvA, transport: tA })
//   const storeB = await blobs({ storage: kvB, transport: tB })
//   // Now storeB.get(hash) will fetch from storeA if needed.

const defer = (fn) => Promise.resolve().then(fn)

const makeSide = () => {
  const hashHandlers = []
  const blobHandlers = []
  return {
    hashHandlers,
    blobHandlers,
    onHash: (h) => { hashHandlers.push(h) },
    onBlob: (h) => { blobHandlers.push(h) },
  }
}

export const memTransportPair = () => {
  const a = makeSide()
  const b = makeSide()

  const deliverHash  = (side, hash) => { for (const h of side.hashHandlers) h(hash, 'peer') }
  const deliverBlob  = (side, bytes) => { for (const h of side.blobHandlers) h(bytes, 'peer') }

  const wrapA = {
    sendHash: (hash) => { defer(() => deliverHash(b, hash)) },
    sendBlob: (bytes) => {
      const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
      defer(() => deliverBlob(b, copy))
    },
    sendWantList: (hashes) => {
      for (const hash of hashes) defer(() => deliverHash(b, hash))
    },
    onHash: (h) => a.onHash(h),
    onBlob: (h) => a.onBlob(h),
    peers: () => ['peer'],
  }

  const wrapB = {
    sendHash: (hash) => { defer(() => deliverHash(a, hash)) },
    sendBlob: (bytes) => {
      const copy = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
      defer(() => deliverBlob(a, copy))
    },
    sendWantList: (hashes) => {
      for (const hash of hashes) defer(() => deliverHash(a, hash))
    },
    onHash: (h) => b.onHash(h),
    onBlob: (h) => b.onBlob(h),
    peers: () => ['peer'],
  }

  return [wrapA, wrapB]
}
