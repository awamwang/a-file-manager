# Webdemo Remote Filesystem — Design

Status: Proposal (design only; no code merged)
Scope: Turn the browser demo (`webdemo/`) from an in-memory mock into a
shared, quota- and TTL-bounded remote filesystem for a multi-user demo.

## 1. Positioning and constraints

The online demo is a **demo**, not a product backend. Confirmed requirements:

1. **Real storage** — files and their bytes actually persist (not a fake tree).
2. **Multi-user sharing** — **everyone sees the same single tree** (one common
   demo drive). Not per-user isolation.
3. **Passive sync only** — no real-time push. A refresh (or navigation) shows
   the latest shared state.
4. **Total storage cap** — hard quota over the whole demo.
5. **Expiration** — uploaded content expires (TTL) and is reclaimed.
6. **Basic thumbnails** — images and videos render thumbnails in icon/grid view.

Because storage is explicitly non-permanent and must carry a **quota** and a
**TTL**, these are *metadata-layer* responsibilities, not object-storage
responsibilities. That is what rules out the previously considered
"COS + 数据万象 (CI)" path for this demo.

## 2. Decision: self-hosted single backend

**One backend service, one shared namespace.**

| Concern | Choice | Why |
|---|---|---|
| Metadata (tree, quota, TTL, thumb state) | SQLite (single instance) | Quota = `SUM(size)`; TTL = one column + janitor. Trivial. Postgres only if multi-instance. |
| Bytes | Local disk `./data/blobs/{id}` | Free quota accounting, no per-GB cost for throwaway demo data. |
| Thumbnails | Self-hosted `sharp` (image) + `ffmpeg` (video frame) → `./data/thumbs/{id}/{size}.webp` | URL-based, no base64 into the list wire. |
| Gateway / rclone (`awam-file`) | **Not used on this path** | That gateway is for *browsing existing remotes*; it gives no writable shared tree, no quota, no TTL. |

Reuse stays on the **frontend wire**: the Vue UI keeps calling the same
`invoke` command names. Only `webdemo`'s `handle()` changes from a synchronous
in-memory router to an async call into this backend.

## 3. Architecture

```
Browser demo (N users)
      │  POST /api/cmd { cmd, args }        (single command egress)
      ▼
Demo FS backend (Node or Go, single instance)
      ├─ SQLite  node table            truth source: tree / quota / TTL / thumb_status
      ├─ Disk    ./data/blobs/{id}     real bytes  (requirement 1)
      └─ Disk    ./data/thumbs/{id}/{size}.webp     lazy sharp / ffmpeg output
```

- All browsers hit the same backend → the shared tree is automatic.
- Every `navigator_list` is a fresh DB read, so **refresh = latest shared state**
  with zero sync machinery (requirement 2 + 3).

## 4. Data model (shared tree + quota + TTL)

```sql
CREATE TABLE node (
  id           TEXT PRIMARY KEY,          -- opaque id (uuid / snowflake)
  parent_id    TEXT REFERENCES node(id),  -- NULL = root of the shared tree
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL,             -- 'dir' | 'file'
  size         INTEGER NOT NULL DEFAULT 0,-- contributes to quota sum
  mtime        INTEGER NOT NULL,          -- epoch ms
  blob_key     TEXT,                      -- file only; path under ./data/blobs
  mime         TEXT,                      -- drives thumbnail strategy
  thumb_status TEXT NOT NULL DEFAULT 'none', -- none|pending|ready|failed
  expires_at   INTEGER,                   -- epoch ms; NULL = never (seed assets)
  deleted      INTEGER NOT NULL DEFAULT 0 -- soft delete = recycle bin
);

CREATE UNIQUE INDEX uq_node_name ON node(parent_id, name) WHERE deleted = 0;
CREATE INDEX ix_node_parent ON node(parent_id) WHERE deleted = 0;
CREATE INDEX ix_node_expiry ON node(expires_at) WHERE deleted = 0 AND expires_at IS NOT NULL;

-- Global counters (single row) for O(1) quota checks.
CREATE TABLE kv (
  key   TEXT PRIMARY KEY,   -- 'used_bytes' | 'quota_bytes' | 'rev'
  value INTEGER NOT NULL
);
```

Shared-tree notes:

- A single fixed root `node` (`parent_id IS NULL`, name = the demo drive) is the
  one tree every user browses.
- Path ↔ id resolution: the frontend speaks Windows-style paths (the mock uses
  `\`). Keep a stable virtual path scheme, e.g. the tree root is `D:\` (a
  synthetic "drive" returned by `navigator_list_drives`), and each node maps to
  `parentVirtualPath + '\' + name`. The backend stores ids and reconstructs the
  same wire paths so the frontend contract is unchanged.
- Concurrency for a demo is last-write-wins at the row level; acceptable. The
  `rev` counter can be bumped on mutation so the client can cheaply detect
  "something changed since I loaded".

### 4.1 Total storage cap (requirement 4)

- Config `QUOTA_BYTES` (e.g. 2 GB) seeded into `kv.quota_bytes`;
  `kv.used_bytes` maintained on insert/delete.
- `POST /upload/init` rejects when `used_bytes + incoming > quota_bytes` or
  `incoming > MAX_FILE_BYTES`, returning
  `{ ok:false, error:"storage_full" }` — the existing frontend error path
  surfaces it.
- `navigator_disk_space` maps to `{ totalBytes: quota_bytes, freeBytes:
  quota_bytes - used_bytes }` → the existing "drive free space" UI becomes a
  live quota meter for free.

### 4.2 Expiration (requirement 5)

- On upload complete: `expires_at = now + TTL` (e.g. 7 days). Seeded demo
  assets get `expires_at = NULL` (long-lived) or a far date.
- Read filter: every listing/statement uses
  `WHERE deleted = 0 AND (expires_at IS NULL OR expires_at > now)`, so expired
  items vanish on the next refresh with no client logic.
- Janitor (in-process timer, e.g. every 5–15 min): physically delete expired
  rows + their blobs + thumbs, and decrement `used_bytes`. Also used to hard-
  purge `deleted = 1` (recycle) after a retention window, and to reclaim quota
  oldest-expired-first if a race briefly overshoots the cap.

## 5. Backend contract

### 5.1 Command envelope (`/api/cmd`)

```jsonc
// request
{ "cmd": "navigator_list", "args": { "path": "D:\\Projects" } }

// response (always a result wrapper; cmd-specific payload in "result")
{ "ok": true, "result": { /* payload */ }, "error": null }
```

Field casing is **camelCase**, matching the Rust→frontend wire already used by
`src/state/provider/*` and the existing `navigator_*`/`file_ops_*` shapes, so
the Vue UI consumes `result` with no adapter.

Commands to serve (semantics preserved from `webdemo/mocks/vfs.ts`):

Read:
`navigator_list` `navigator_stat` `navigator_search` `navigator_drill_list`
`navigator_list_drives` `navigator_default_path` `navigator_expand_path`
`navigator_parent` `navigator_disk_space` `navigator_user_folders`
`navigator_shell_places`

Write:
`file_ops_create_dir` `file_ops_create_file` `file_ops_rename` `file_ops_copy`
`file_ops_move` `file_ops_delete` `file_ops_delete_permanent`
`file_ops_name_exists` `file_ops_name_conflict_info` `file_ops_clipboard_set`
`file_ops_clipboard_get` `file_ops_clipboard_clear` `file_ops_fingerprints`
`file_ops_can_recycle` `file_ops_undo` `file_undo_pop`

Key response payloads (unchanged from the mock so the UI is untouched):

```jsonc
// navigator_list.result
{
  "path": "D:\\Projects",
  "entries": [
    {
      "name": "photo.jpg",
      "path": "D:\\Projects\\photo.jpg",
      "kind": "file",
      "size": 1834211,
      "modifiedMs": 1733000000000,
      "providerKind": null,
      "isLink": null,
      "linkTarget": null,
      "thumbnailUrl": "/thumb/01H.../128.webp"   // NEW: only when thumb_status=ready; else omit/null
    }
  ],
  "dirCount": 3,
  "fileCount": 7,
  "error": null
}

// file_ops_* mutation result
{ "ok": true, "paths": ["D:\\Projects\\photo.jpg"], "error": null, "errorCode": null }
```

### 5.2 Non-invoke endpoints (storage + thumbnails)

`POST /upload/init`
```jsonc
// req  { "parentId": "...", "name": "clip.mp4", "size": 123456, "mime": "video/mp4" }
// res  { "ok": true, "uploadId": "01H...", "mode": "multipart" | "presigned-local" }
// res  { "ok": false, "error": "storage_full" | "too_large" }   // quota gate lives here
```

`PUT /upload/put?uploadId=01H...`  — raw bytes to a staging file
`POST /upload/complete`
```jsonc
// req  { "uploadId": "01H..." }
// res  { "ok": true, "result": { "paths": ["D:\\Projects\\clip.mp4"] } }
// side effects: move staging → blobs/{id}; INSERT node(expires_at=now+TTL,
//   thumb_status='pending'); used_bytes += size; enqueue thumbnail job
```

`GET /thumb/{id}/{size}.webp`
- Serve cached `thumbs/{id}/{size}.webp` if present (immutable URL → long cache).
- Else: images → `sharp` resize on the fly; video → `ffmpeg -ss <t> -vframes 1`
  then resize; persist; return. On failure → `thumb_status='failed'`, return 404
  (client shows the type-icon placeholder).
- Single canonical size (128) is enough for a demo; request other sizes → same
  lazy pipeline.

`GET /file/{id}` — download / inline play (honor `Range` for `<video>`),
`Content-Disposition` from node name. Kept same-origin so no presigned URLs /
COS CORS are needed.

`GET /health` — `{ ok:true, service:"afm-webdemo-fs", usedBytes, quotaBytes }`.

## 6. `handle()` → fetch refactor points

`webdemo/mocks/vfs.ts` currently exports a **synchronous** `handle(cmd, args)`
returning in-memory data. Refactor:

1. **Split, don't replace.** Route only "file truth" commands to the backend;
   keep demo-decorative state (settings, work groups, projects, favorites,
   platform capabilities) local so it isn't forced server-side:

   ```ts
   // webdemo/mocks/vfs.ts  →  rename to webdemo/api.ts
   const REMOTE = new Set([
     "navigator_list","navigator_stat","navigator_search","navigator_drill_list",
     "navigator_disk_space","navigator_list_drives","navigator_user_folders",
     "navigator_shell_places","navigator_default_path","navigator_expand_path","navigator_parent",
     "file_ops_create_file","file_ops_create_dir","file_ops_rename","file_ops_copy",
     "file_ops_move","file_ops_delete","file_ops_delete_permanent",
     "file_ops_name_exists","file_ops_name_conflict_info",
     "file_ops_clipboard_set","file_ops_clipboard_get","file_ops_clipboard_clear",
     "file_ops_fingerprints","file_ops_undo","file_undo_pop",
   ]);

   export async function handle(cmd: string, a: any = {}) {
     if (REMOTE.has(cmd)) return post("/api/cmd", { cmd, args: a }).then(r => r.result);
     return localHandle(cmd, a); // original switch of the local-only cases
   }
   ```

2. **Async surface is fine.** `navigatorBrowse.ts` / `src/state/provider/*`
   already `await invoke(...)`; making `handle` async does not ripple further.
   Verify the webdemo invoke shim accepts a Promise (the real Tauri `invoke`
   already does).

3. **Create-file becomes a 3-step upload.** `file_ops_create_file` in the
   REMOTE branch calls `init → put → complete` and returns the same
   `{ ok, paths, error, errorCode }` shape, so callers are unchanged. Quota
   rejection returns through the existing error UI.

4. **Flip the capability switch.** In `localHandle`, set
   `platform_capabilities.systemThumbnails = true` (demo mode) and keep
   `shellIcons = false` (a web demo has no OS shell icons). This is the only
   place thumbnails were previously turned off (`vfs.ts` returns `[]` from
   `shell_icon_get_many`).

5. **Thumbnails by URL, never base64.** In icon/grid view the entry's
   `thumbnailUrl` feeds `<img :src>` directly. Do **not** route through the
   desktop `shell_icon_get_many` batch/base64 channel — that is the exact
   pattern that blows the LRU/byte budget (docs/shell-icon-thumbnail-loading.md
   §cache budget, and the 2.1–2.6 MB/video note). Keep the visible-window /
   cancel-window logic from `src/state/thumbRequestPlan.ts`: request
   `thumbnailUrl` only for the visible window; `thumb_status != ready` shows the
   placeholder.

6. **Cache-busting on rename/move.** Because blob/metadata identity is by `id`
   (not path) and the thumbnail URL is `/thumb/{id}/{size}.webp`, renaming a
   file does not invalidate a still-valid thumb, but a re-upload of the same
   name gets a new `id` → new URL → new thumb. No client cache-key gymnastics.

## 7. Passive sync (requirement 3)

- Navigation and F5 already re-issue `navigator_list` → backend DB read →
  latest shared state. Nothing to add.
- Optional (not required): on `visibilitychange` → `visible`, silently
  re-list the current directory so switching back to a background tab also
  refreshes. Cheap; keeps the "no real-time push" promise.

## 8. Sequence (demo-specific flows)

Upload (quota gate + TTL + async thumbnail):
```
Browser              Backend              Disk           Thumb worker
 │ POST /upload/init {name,size,mime}
 ├────────────────────▶ quota + size check (used+size<=QUOTA)
 │◀── {uploadId} ──────┤
 ├──── PUT /upload/put ─▶ stage bytes
 ├──── POST /upload/complete
 │                     ├─ INSERT node(expires_at=now+TTL, thumb=pending)
 │                     ├─ used_bytes += size
 │                     └─ enqueue ───────────────────────▶ sharp / ffmpeg
 │◀── {ok, paths} ─────┘                                   → thumbs/{id} → ready
 │ (next list: thumbnailUrl appears once ready; else placeholder)
```

List / refresh (passive sync + expiry filter + thumb URL):
```
Browser (refresh)   navigator_list(path)
 ├────────────────────▶ SELECT children WHERE deleted=0 AND (expires>now OR NULL)
 │◀── entries[+thumbnailUrl?] ─┘
 │ <img src=/thumb/{id}/128.webp>   (200 immutable / 404→placeholder)
```

## 9. Scaling path (explicitly out of scope now)

Single instance + SQLite + local disk is right for a demo. If it must scale:
swap SQLite→Postgres (quota under row lock), blobs→shared object store
(MinIO/COS), and the thumbnail URLs become presigned. The frontend wire and
`handle()` split above stay identical — only the storage rows change.

## 10. Assumptions

- **Shared namespace**: all demo users see and mutate one tree. (Confirmed.)
- The synthetic drive root `D:\` is the demo drive; `navigator_list_drives`
  returns just it with `label` = "演示盘" and free/total from the quota.
- Light/no auth for the demo; anyone can drop files. If abuse is a concern, a
  per-session write throttle is the smallest addition (does not change the tree).

## 11. Honest boundaries

- The current repo has **no thumbnail/CI/upload endpoint** on any backend
  (`awam-file` gateway exposes only `list/stat/read/resolve/download` per
  docs/macos-feature-availability-2026-11-26.md). Everything in §5.2 is new.
- `ffmpeg` frame extraction fails on corrupt/very long videos: always set
  `thumb_status='failed'` and 404 so the worker never wedges (mirrors the
  desktop "G negative cache" idea).
- Quota is enforced at init; a concurrent burst can momentarily exceed it before
  `complete` — the janitor's oldest-expired-first reclaim closes that gap.
- Thumbnail format params (`sharp` quality, ffmpeg seek time) are placeholders;
  tune against a real sample set before publishing.
