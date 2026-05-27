// In-memory KV with the same shape as cachekv. Mainly used by tests
// (Node has no Cache API yet) and by callers who want a fresh,
// non-persistent store per process — see the memTransport pattern in
// BLOBS.md §Transport agnosticism.
//
// Same contract as cachekv.js: keys are strings, values are
// Uint8Array. `put` defensively copies its input so a caller mutating
// the buffer afterwards cannot retroactively change what was stored.

export const memkv = async () => {
  const map = new Map()

  return {
    get: async (key) => {
      const v = map.get(key)
      return v === undefined ? undefined : new Uint8Array(v)
    },
    put: async (key, value) => {
      let bytes
      if (value instanceof Uint8Array) {
        bytes = new Uint8Array(value)
      } else if (value instanceof ArrayBuffer) {
        bytes = new Uint8Array(value)
      } else if (typeof value === 'string') {
        bytes = new TextEncoder().encode(value)
      } else {
        throw new TypeError('memkv.put: value must be Uint8Array, ArrayBuffer, or string')
      }
      map.set(key, bytes)
    },
    has: async (key) => map.has(key),
    rm: async (key) => { map.delete(key) },
    clear: async () => { map.clear() },
  }
}
