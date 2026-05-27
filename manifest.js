// Canonical JSON manifest codec for anproto-blobs.
//
// Manifest bytes MUST be UTF-8 canonical JSON per RFC 8785 (JCS) — see
// BLOBS.md §Resolved decisions #2. The same logical manifest emitted by
// any conformant implementation produces byte-identical output and
// therefore the same sha256 hash. That hash is the blob's external
// identifier.
//
// JCS rules covered here, sufficient for the v1 manifest shape:
//   - object keys sorted lexically (UTF-16 code-unit order, which is
//     JavaScript's default string comparison)
//   - no insignificant whitespace
//   - JSON-spec string escapes (JSON.stringify already conforms for
//     well-formed UTF-16 input)
//   - integers serialized via String() — matches JCS for all values in
//     the safe-integer range, which covers every numeric field a v1
//     manifest emits (size, version, chunk sizes, timestamps)
//
// Non-integer numbers throw rather than risk a non-canonical
// serialization. A v1 manifest has no float-valued fields; if a future
// schema needs them, the JCS number-formatting algorithm lands then.
//
// This module also performs strict schema validation. `parseManifest`
// throws on anything that isn't a well-formed v1 manifest, which is
// what lets the small-blob fast path safely disambiguate "these bytes
// happen to look JSON-y" from "these bytes are a real manifest" — see
// BLOBS.md §Resolved decisions #18 and §Blob handle.

const CHUNKER_ID = 'fastcdc-64-256-2048'
const HASH_LEN = 44

const canonical = (v) => {
  if (v === null) return 'null'
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) {
      throw new TypeError('canonical JSON: non-finite number')
    }
    if (!Number.isInteger(v)) {
      throw new TypeError('canonical JSON: non-integer number not supported in v1')
    }
    if (!Number.isSafeInteger(v)) {
      throw new TypeError('canonical JSON: integer outside safe range')
    }
    return String(v)
  }
  if (typeof v === 'string') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']'
  if (typeof v === 'object') {
    const keys = Object.keys(v).sort()
    const parts = []
    for (const k of keys) {
      parts.push(JSON.stringify(k) + ':' + canonical(v[k]))
    }
    return '{' + parts.join(',') + '}'
  }
  throw new TypeError('canonical JSON: unsupported value type ' + typeof v)
}

export const stringifyManifest = (m) => canonical(m)

const isHash = (s) =>
  typeof s === 'string' && s.length === HASH_LEN

const isNonNegInt = (n) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

const validateChunks = (chunks, declaredSize) => {
  if (!Array.isArray(chunks)) {
    throw new Error('manifest.chunks must be an array')
  }
  let total = 0
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]
    if (!c || typeof c !== 'object') {
      throw new Error(`manifest.chunks[${i}] must be an object`)
    }
    if (!isHash(c.hash)) {
      throw new Error(`manifest.chunks[${i}].hash must be a 44-char string`)
    }
    if (!isNonNegInt(c.size) || c.size === 0) {
      throw new Error(`manifest.chunks[${i}].size must be a positive integer`)
    }
    total += c.size
    if (total > Number.MAX_SAFE_INTEGER) {
      throw new Error('manifest chunk sizes overflow safe integer range')
    }
  }
  if (total !== declaredSize) {
    throw new Error(
      `manifest.size (${declaredSize}) does not equal sum of chunk sizes (${total})`
    )
  }
}

const validateDerivedFrom = (d) => {
  if (!d || typeof d !== 'object') {
    throw new Error('manifest.derivedFrom must be an object')
  }
  if (!isHash(d.source)) {
    throw new Error('manifest.derivedFrom.source must be a 44-char hash')
  }
  if (!isHash(d.op)) {
    throw new Error('manifest.derivedFrom.op must be a 44-char hash')
  }
}

export const validateManifest = (m) => {
  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    throw new Error('manifest must be an object')
  }
  if (m.type !== 'blob-manifest') {
    throw new Error(`manifest.type must be "blob-manifest", got ${JSON.stringify(m.type)}`)
  }
  if (m.version !== 1) {
    throw new Error(`unsupported manifest.version ${JSON.stringify(m.version)}`)
  }
  if (!isNonNegInt(m.size)) {
    throw new Error('manifest.size must be a non-negative safe integer')
  }
  if (!isHash(m.sha256)) {
    throw new Error('manifest.sha256 must be a 44-char string')
  }
  if (m.chunker !== CHUNKER_ID) {
    throw new Error(`unsupported manifest.chunker ${JSON.stringify(m.chunker)}`)
  }

  const hasChunks = 'chunks' in m
  const hasDerived = 'derivedFrom' in m
  if (hasChunks === hasDerived) {
    throw new Error('manifest must contain exactly one of chunks or derivedFrom')
  }
  if (hasChunks) validateChunks(m.chunks, m.size)
  else validateDerivedFrom(m.derivedFrom)

  return m
}

export const parseManifest = (text) => {
  if (typeof text !== 'string') {
    throw new TypeError('parseManifest: expected string')
  }
  return validateManifest(JSON.parse(text))
}

// Returns true if `bytes` decode as a valid v1 manifest. Used by put()
// to force the manifest path for small inputs whose literal bytes
// happen to be a valid manifest (BLOBS.md §Resolved decisions #18).
export const looksLikeManifest = (bytes) => {
  try {
    parseManifest(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    return true
  } catch {
    return false
  }
}
