# anproto-blobs

**Authenticated non-networked bytes for the ANProto stack.**

Content-addressed, chunked blob storage for the ANProto family of
projects (`anproto`, `apds`, `wiredove`, `anproto-git`). Isomorphic
across Deno and the browser. Transport-agnostic — bytes verify on
receipt regardless of how they got here (WebSocket, WebRTC, HTTP,
USB stick).

Status: design-phase. The full spec lives in [anproto-git/BLOBS.md](../anproto-git/BLOBS.md)
while `anproto-git` is the first consumer that drives the API.

Family taglines:

- **anproto** — Authenticated Non-networked Protocol
- **anproto-blobs** — Authenticated non-networked bytes
- **anproto-git** — Authenticated non-networked git
