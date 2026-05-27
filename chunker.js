// FastCDC content-defined chunker, parameters frozen for anproto-blobs.
//
// Per BLOBS.md §Resolved decisions #1 and #14:
//   - Constants frozen: min=64KiB, avg=256KiB, max=2MiB
//   - Identifier in manifests: "fastcdc-64-256-2048"
//   - Reference implementation lives in this repo. Any retune ships
//     under a new identifier ("fastcdc-...-v2"), never overwrites.
//   - Gear table is deterministically generated from a documented seed
//     so other-language ports can reproduce it byte-for-byte. The
//     companion test vectors (test/fastcdc-vectors.json) lock the
//     output: input bytes -> chunk boundary offsets and chunk hashes.
//
// Algorithm: FastCDC with normalized chunking (Xia et al., USENIX ATC
// 2016). Two masks bias chunk size around the average:
//   - MASK_S (more bits set): used before reaching the normal size,
//     making cuts less likely and pushing small chunks toward the avg.
//   - MASK_L (fewer bits set): used after the normal size, making cuts
//     more likely and capping the right tail toward the avg.
//
// We use 32-bit arithmetic for the rolling hash because the cut check
// only inspects low bits (<=20). The MSB lost on each `(fp << 1)` does
// not affect the masked bits we test. This keeps the inner loop
// tight in V8 / SpiderMonkey without BigInt.

export const MIN_SIZE = 64 * 1024
export const AVG_SIZE = 256 * 1024
export const MAX_SIZE = 2 * 1024 * 1024
export const CHUNKER_ID = 'fastcdc-64-256-2048'

// Normalization level NL=2 around log2(AVG_SIZE)=18:
//   MASK_S = 20 bits set in the low 20 (stricter cut: ~1/2^20 per byte)
//   MASK_L = 16 bits set in the low 16 (laxer cut:    ~1/2^16 per byte)
const MASK_S = 0x000FFFFF
const MASK_L = 0x0000FFFF

// Gear table: 256 random 32-bit words. Generated deterministically via
// SplitMix32 seeded with 0xA9C0EB47 (chosen once; this seed is the
// canonical anproto-blobs constant). Ports in other languages reproduce
// the table by running the same SplitMix32 with the same seed.
const SEED = 0xA9C0EB47

const buildGearTable = () => {
  const table = new Uint32Array(256)
  let s = SEED >>> 0
  for (let i = 0; i < 256; i++) {
    s = (s + 0x9E3779B9) >>> 0
    let z = s
    z = Math.imul(z ^ (z >>> 16), 0x85EBCA6B) >>> 0
    z = Math.imul(z ^ (z >>> 13), 0xC2B2AE35) >>> 0
    z = (z ^ (z >>> 16)) >>> 0
    table[i] = z
  }
  return table
}

export const GEAR = buildGearTable()

// Returns the byte length of the next chunk starting at `offset`.
// Always >= min(MIN_SIZE, remaining); always <= MAX_SIZE.
export const nextChunkLength = (data, offset) => {
  const remaining = data.length - offset
  if (remaining <= MIN_SIZE) return remaining

  const endAt = remaining < MAX_SIZE ? remaining : MAX_SIZE
  const normalEnd = remaining < AVG_SIZE ? remaining : AVG_SIZE
  const stage1End = normalEnd < endAt ? normalEnd : endAt

  let fp = 0
  let i = MIN_SIZE

  while (i < stage1End) {
    fp = (((fp << 1) >>> 0) + GEAR[data[offset + i]]) >>> 0
    if ((fp & MASK_S) === 0) return i + 1
    i++
  }
  while (i < endAt) {
    fp = (((fp << 1) >>> 0) + GEAR[data[offset + i]]) >>> 0
    if ((fp & MASK_L) === 0) return i + 1
    i++
  }
  return endAt
}

// Yields chunk views into `data`. Each yielded Uint8Array is a
// zero-copy subarray of the input; callers that retain chunks past
// the iteration MUST copy (e.g. `new Uint8Array(view)`).
export function* fastCDC(data) {
  if (!(data instanceof Uint8Array)) {
    throw new TypeError('fastCDC: expected Uint8Array')
  }
  let pos = 0
  while (pos < data.length) {
    const len = nextChunkLength(data, pos)
    yield data.subarray(pos, pos + len)
    pos += len
  }
}
