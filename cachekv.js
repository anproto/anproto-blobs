// Binary-aware KV store backed by the Cache API.
//
// Works identically in Deno and in browsers — `globalThis.caches` is provided
// by both. Keys are arbitrary strings (typically 44-char base64 sha256
// hashes); values are Uint8Array bytes of any size.
//
// This is the simplification path discussed in BLOBS.md: rather than
// shipping separate `fsStorage` (Deno) and `opfsStorage` (browser) adapters,
// we use the one primitive that already runs in both environments.
//
// Modeled on apds/lib/cachekv.js but:
//   - returns Uint8Array (not string) so binary blobs round-trip losslessly
//   - uses a synthetic `https://anproto-blobs/` URL namespace (not localhost)
//   - adds `has(key)`
//   - drops the dependency on the `idb` package (cachekv never needed it)
//
// Note: no `keys()` for now. Browsers implement `cache.keys()` but Deno
// does not yet (it's a Cache spec method that will land eventually). None
// of the M0 use cases need enumeration — blob lookup is always by hash
// from signed messages. If/when we need to enumerate (for GC), we'll add
// a side-index then.

const NAMESPACE = 'https://anproto-blobs/'

const urlFor = (key) => NAMESPACE + encodeURIComponent(key)

const decodeKey = (url) => decodeURIComponent(url.slice(NAMESPACE.length))

export const cachekv = async (appId = 'anproto-blobs') => {
  if (!('caches' in globalThis)) {
    throw new Error(
      'cachekv: globalThis.caches not available. ' +
      'Need a browser, Deno, or another runtime that implements the Cache API.'
    )
  }

  const cache = await caches.open(appId)

  const obj = {}

  obj.get = async (key) => {
    const res = await cache.match(urlFor(key))
    if (!res) return undefined
    return new Uint8Array(await res.arrayBuffer())
  }

  obj.put = async (key, value) => {
    // Accept Uint8Array, ArrayBuffer, or string (utf-8 encoded).
    let bytes
    if (value instanceof Uint8Array) {
      bytes = value
    } else if (value instanceof ArrayBuffer) {
      bytes = new Uint8Array(value)
    } else if (typeof value === 'string') {
      bytes = new TextEncoder().encode(value)
    } else {
      throw new TypeError('cachekv.put: value must be Uint8Array, ArrayBuffer, or string')
    }
    // Cache.put overwrites a matching URL; no explicit delete needed.
    await cache.put(urlFor(key), new Response(bytes))
  }

  obj.has = async (key) => {
    const res = await cache.match(urlFor(key))
    return res !== undefined
  }

  obj.rm = async (key) => {
    await cache.delete(urlFor(key))
  }

  obj.clear = async () => {
    await caches.delete(appId)
  }

  return obj
}
