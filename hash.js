// Raw-byte sha256, base64-encoded. 44 characters with padding.
//
// Stack-wide rule (BLOBS.md §Goal): one hash function for binary,
// sha256(rawBytes) -> base64, 44 chars. Same algorithm in anproto-git,
// wiredove, and apds (after the apds string-vs-bytes split).
//
// This is the binary-bytes sibling of anproto's `an.hash(string)`.
// Ships locally per BLOBS.md §Resolved decisions #12 ("ship hashBytes
// inline in anproto-blobs (~5 lines); upstream the split later"). When
// the lib stabilizes, this moves to anproto/an.js and this file goes
// away.

const b64 = (bytes) => {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s)
}

export const hashBytes = async (bytes) => {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('hashBytes: expected Uint8Array')
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return b64(new Uint8Array(digest))
}
