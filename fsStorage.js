// Deno filesystem storage backend — optional swap-in for cachekv.
//
// Use for server workloads that need direct filesystem access (rsync
// backup, git index-pack piping, or storage exceeding Cache API quota).
// Same get/put/has/rm/clear interface as cachekv.js.
//
// Layout: <dir>/<aa>/<bb>/<safe-hash>
// <aa>/<bb> = first 2 + next 2 chars of the hash, after making it
// filesystem-safe by replacing '+' with '-' and '/' with '_'.
// Same scheme as anproto-git/blob.js.
//
// Writes are atomic: tmp file beside the target, then Deno.rename().
// Concurrent puts of the same hash are harmless — all writers produce
// the same bytes (content-addressed), so last-write-wins is fine.
//
// Deno-only: uses Deno.readFile, Deno.writeFile, Deno.mkdir,
// Deno.rename, Deno.remove, Deno.stat. Does not run in browsers.

const safe = (hash) => hash.replace(/\+/g, '-').replace(/\//g, '_')

const pathFor = (dir, hash) => {
  const s = safe(hash)
  return `${dir}/${s.slice(0, 2)}/${s.slice(2, 4)}/${s}`
}

const coerceBytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (typeof value === 'string') return new TextEncoder().encode(value)
  throw new TypeError('fsStorage: value must be Uint8Array, ArrayBuffer, or string')
}

export const fsStorage = (dir = 'data/blobs') => {
  const ensureParent = async (filePath) => {
    const parent = filePath.slice(0, filePath.lastIndexOf('/'))
    await Deno.mkdir(parent, { recursive: true })
  }

  return {
    get: async (key) => {
      try {
        return await Deno.readFile(pathFor(dir, key))
      } catch (e) {
        if (e instanceof Deno.errors.NotFound) return undefined
        throw e
      }
    },

    put: async (key, value) => {
      const bytes = coerceBytes(value)
      const dst = pathFor(dir, key)
      const tmp = dst + '.tmp.' + Math.random().toString(36).slice(2)
      await ensureParent(dst)
      await Deno.writeFile(tmp, bytes)
      await Deno.rename(tmp, dst)
    },

    has: async (key) => {
      try {
        await Deno.stat(pathFor(dir, key))
        return true
      } catch {
        return false
      }
    },

    rm: async (key) => {
      try {
        await Deno.remove(pathFor(dir, key))
      } catch (e) {
        if (!(e instanceof Deno.errors.NotFound)) throw e
      }
    },

    clear: async () => {
      try {
        await Deno.remove(dir, { recursive: true })
      } catch (e) {
        if (!(e instanceof Deno.errors.NotFound)) throw e
      }
    },
  }
}
