# Per-directory view memory + Load system view config

Status: **Draft / proposal** — needs the "Open decisions" resolved before it becomes an ADR.
Scope: two new settings in AFM. Cross-cuts `navigator`, `settings`, `platform`, and (feature 2) the Windows Registry / macOS `.DS_Store`.

---

## 1. What is being added

Two independent, default-off user settings:

1. **Per-folder view memory** (`文件夹单独记录视图`) — when ON, AFM records the *final* resolved
   view configuration of each folder and persists it to a **hidden file inside that folder**.
   Reopening the folder restores that view instead of the global default.
2. **Load system view config** (`加载系统视图配置`) — when ON, when AFM opens a folder it reads the
   platform-native per-folder view settings that it *can* reliably read (Windows Shell Bags registry
   + `desktop.ini`; macOS `.DS_Store`) and applies them directly to the opened directory.

Both are "per-directory view source" features. They overlap, so the precedence between them (and the
existing global setting) is the core of this design, not the file format.

---

## 2. Current state (verified in code)

- View/display state is **app-global only**:
  - `src/state/navigatorViewMode.ts:58-64` — `navigatorViewMode`, `navigatorGroupBy`,
    `navigatorGroupDirection` module singletons; `collapsedGroupKeys` is session-only by design.
  - `src/state/navigatorSort.ts:13-14` — `sortColumn`, `sortDirection`.
  - `src/state/navigatorColumns.ts` — column layout, **no persistence**; widths live as an ephemeral
    ref in `src/views/NavigatorView.vue` reset on each mount.
  - Hydrated once globally via `src/state/applySessionSettings.ts:15-21` from `core.*` keys.
- Work-group open state (`src-tauri/src/work_groups/types.rs:51-93`) keys tab identity by `path` but
  carries **no view fields**.
- Settings: single store `settings.json`, flat dotted keys, `SETTINGS_SCHEMA_VERSION = 19`
  (`src-tauri/src/settings/types.rs:7`), additive migration ladder in `migrate.rs`.
- **Dead placeholder** `power.perPathOverridesEnabled` (`defaults.rs:626-634`, default `true`) is the
  intended-but-unwired hook for "per-path navigator defaults override group/global". It is referenced
  only by i18n, `settingsUi.ts`, and an icon glyph — no functional consumer.
- **No** `desktop.ini` / `.DS_Store` / Shell Bags / `BagMRU` handling exists anywhere in `src-tauri`.
- Hidden files are **attribute-based**, not name-based (`src-tauri/src/navigator/attrs.rs:14-76`); the
  non-Windows path hard-returns `hidden:false`. The only in-folder dotfile precedent is the transient
  `.afm-staging-*` temp (`src-tauri/src/file_ops/safe_io.rs:131,579`), filtered from listings.
- Windows `windows` crate already enables `Win32_UI_Shell`, `_Shell_Common`, `_System_Com`, `_Ole`,
  `_System_Registry` (`Cargo.toml:74-92`); `Reg*W` reads already proven in `autostart.rs` /
  `new_templates.rs`. macOS uses `objc2` for window chrome only; no plist/`.DS_Store` reader.
- Platform code is gated behind `PlatformCapabilities` (`src-tauri/src/platform/mod.rs`), deliberately
  avoiding scattered `#[cfg(target_os=…)]` (see `lib.rs:148-155`).

Precedent that display mode is *session/global, not per-directory*: ADR 0030 (sort/group are global keys),
ADR 0031 (drill on/off + per-pane depth are session state). This proposal intentionally breaks that rule
for the two opt-in features.

---

## 3. Domain model

Introduce one canonical notion, **`FolderView`**, resolved per directory on open:

```
FolderView {
  view_mode:        NavigatorViewMode      // icons*/list/details/tiles/content
  sort_column:      Option<SortColumnId>
  sort_direction:   Option<SortDirection>
  group_by:         Option<GroupId>
  group_direction:  Option<SortDirection>
  details_columns:  Option<ColumnLayout>   // ids + widths + order
  icon_size:        Option<u32>            // only if decoupled from view_mode
  source:           Resolved | Default | System | Memory
}
```

Resolution order for a folder `P` (this is the contract; the settings only toggle which layers are live):

```
1. global default          (core.navigator* — always present)
2. load system view config (if setting 2 ON and platform-readable)   → system layer
3. per-folder view memory  (if setting 1 ON and AFM file present)     → memory layer (highest)
```

**memory layer > system layer > global** is proposed (a folder AFM itself recorded should beat a stale
OS value the user never touched in AFM). See Open decision D2.

On open of `P`:
- Compute the winning `FolderView`, push it into the singletons *for this navigation only* (i.e. the
  refs become path-aware or are overwritten per navigation — see D1).
- If setting 1 is ON, on folder *leave* / settings-change, write the final resolved `FolderView` to
  `P`'s memory file (debounced, atomic via the existing `safe_io` staging pattern).
- The two settings are read from `settings.json`; the `FolderView` payload itself never lives there.

---

## 4. Feature 1 — per-folder view memory (hidden file)

### 4.1 Where it lives, format
- One file per browsed folder. Proposed name: **`.afm-view.json`** (JSON, schema-versioned).
  - Do **not** call it a "sidecar" (that word already means native binary deps in
    `managed_dependency`/`tool_runtime`).
- Schema-versioned with its own tiny version field so it can evolve independently of
  `SETTINGS_SCHEMA_VERSION` (they are different stores; do not reuse the settings migration ladder).
- Store the resolved `FolderView` (the layers in §3 that AFM controls), not raw OS blobs.

### 4.2 Hidden semantics — platform split (important)
- **Windows:** write the file, then set `FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM` via the existing
  `attrs.rs` path so it matches how Explorer hides `desktop.ini`. Filter the name from listings
  regardless of `core.showHidden` (mirror the `.afm-staging-*` filter).
- **macOS/Linux:** leading-dot makes it a *unix* hidden file, but AFM's attribute-based hider returns
  `hidden:false` there (`attrs.rs:67-76`). So AFM must hide it **by name convention**, not by attribute,
  and that filter must be added to the listing path. Confirm we want name-based hiding (D3).

### 4.3 Write constraints / edge cases
- Read-only folder, insufficient perms, network share, or unwritable volume → **skip the write, fail
  open**: the feature must never block navigation or surface a scary error. Log at debug.
- Avoid writing on pure traversal: persist only when the user actually changed a view control while the
  folder was current, or on navigation-away if changed (debounce; don't touch every directory browsed).
- Never write into system/protected areas during a bulk listing; treat it like `safe_io` staging —
  temp-then-rename.
- Consider a size/entry cap and pruning (folders deleted → orphan files are simply never read; no GC
  needed, but document that they accumulate like `.DS_Store`).

### 4.4 Reconcile the dead flag
- **Preferred:** wire the two settings *through* the existing `power.perPathOverridesEnabled` idea rather
  than minting a third parallel concept. Options in D1.

---

## 5. Feature 2 — load system view config (read-only)

Reliability note carried from prior research: **reading** OS per-folder view config is feasible;
**writing** it is fragile (private binary formats + Explorer/Finder cache that overwrites on window
close). So this feature is **read-only / one-shot on open** — it does not write back to the OS.

### 5.1 Windows
Two sources, union them with a documented precedence (`desktop.ini` when present is the folder's own
intent; else Bags):
- **Shell Bags registry**: `HKCU\Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\Bags`
  (+ the legacy `HKCU\Software\Microsoft\Windows\Shell\Bags` mirror). `BagMRU` maps path → bag id.
  Per-bag values to decode: `Mode` / `LogicalViewMode` / `IconSize` / `FolderType` → view mode;
  `Sort` (REG_BINARY) → sort field+dir; `GroupView`/`GroupByKey:FMTID`/`GroupByKey:PID`/`GroupByDirection`
  → grouping; `ColInfo` → columns. These are **undocumented binary**; treat decoding as best-effort,
  map only fields we can confidently decode, ignore the rest.
- **desktop.ini `[ViewState]`** (`Mode`, `Vid`, `FolderType`) when the folder carries it.
- Read via existing registry helpers; no need for `IFolderView2` (that drives a *live* window, not a
  persisted foreign folder).

### 5.2 macOS
- Parse the folder's **`.DS_Store`** for the view records: view style (`FXPreferredViewStyle` per-folder
  override), sort key + direction, arranged-by, icon/grid/text size, list column visibility/widths,
  window bounds. Needs a `.DS_Store` reader (B-tree/plist) — a new dependency or a small in-house parser;
  none enabled today. Best-effort decode, ignore unknown records.

### 5.3 Gating & failure
- New capability flag, e.g. `PlatformCapabilities.system_view_config_readable` (true on Windows, true on
  macOS once the reader lands, false elsewhere / webdemo), per the "no scattered cfg" convention.
- Parse failures, locked/foreign `.DS_Store`, missing bag, non-NTFS/network paths → fall back silently
  to the global default. Feature 2 must never block or distort navigation.
- A one-time restart of the current view after read (mirrors the "set then re-target" trick Finder needs)
  is acceptable but should be invisible.

---

## 6. Settings changes

Add two Core booleans (both default **false**, so global behavior is unchanged unless opted in):

- `core.navigatorPerFolderViewMemory` (feature 1) — "Remember each folder's view (stored in the folder)".
- `core.navigatorLoadSystemView` (feature 2) — "Load the system file manager's view when opening a folder".

Mechanical steps (per AGENTS.md):
1. Add both `def(...)` rows in `defaults.rs` `raw_setting_definitions()`.
2. Bump `SETTINGS_SCHEMA_VERSION` 19 → 20 (`types.rs:7`).
3. Add `(19, 20)` arm in `migrate_step` with the `or_insert` backfill (`migrate.rs`).
4. Add i18n keys to **every** locale under `src/i18n/locales/` (`test:i18n` enforces parity).
5. Group them in `settingsUi.ts` (likely under Core / Navigator) + glyph if needed.
6. Cargo migration test mirroring `migrate.rs` tests.
7. Baseline test per ADR 0025 for each new external behavior (see §8).

> Bumping `SETTINGS_SCHEMA_VERSION` / editing `migrate.rs` beyond additive is an **Ask-first** boundary.
> This plan is additive; still confirm before executing.

---

## 7. Conflicts & risks (the grill)

1. **Singleton refs assume one global truth.** Per-directory view means threading the current path
   through every setter + hydration, or overwriting refs on each navigation. This is the biggest
   refactor and touches `navigatorViewMode.ts`, `navigatorSort.ts`, `applySessionSettings.ts`.
2. **Two persistence stores.** `settings.json` has a single migrate ladder; the per-folder file and the
   OS sources are separate stores with their own evolution. Do not shoehorn them into `migrate.rs`.
3. **Precedence between the two new features** is undefined in the brief — resolved by §3, but see D2.
4. **`power.perPathOverridesEnabled`** already claims "per-path overrides" — shipping a separate Core
   flag without reconciling leaves two overlapping answers to one question.
5. **Hiding is platform-dependent** — attribute (Windows) vs name (macOS). "Hidden file" is not a
   single operation.
6. **Terminology**: "sidecar" is taken; use "per-folder view file" / `.afm-view.json`.
7. **Write side-effects**: creating files in every folder the user browses (feature 1) can surprise on
   read-only media, synced/cloud folders, and version-control trees (like `.DS_Store` complaints).
   Mitigate: only write on explicit user change; skip unwritable locations.
8. **Undocumented binary formats** (Bags `Sort`/`ColInfo`, `.DS_Store`) can mis-decode across OS versions;
   keep decode best-effort and version-gated.

---

## 8. Verification plan (ADR 0025)

- Backend cargo tests in a temp dir: (a) write→read round-trip of `.afm-view.json`; (b) resolution order
  global/system/memory with each setting on/off; (c) graceful skip on read-only dir; (d) migration 19→20.
- Windows-only: `#[ignore]`d real-registry test that reads a known bag + a deterministic unit test over
  captured `Sort`/`ColInfo` bytes (offline fixture, no live registry in `npm test`).
- macOS-only: `.DS_Store` parser over a captured fixture file.
- Static gate for FE↔BE command-name parity of any new Tauri commands, wired into `package.json` `test`
  chain + coverage ledger row.
- No e2e / Playwright.

---

## 9. Open decisions (need confirmation)

- **D1 — Setting 1 vs the dead `power.perPathOverridesEnabled` flag.** Reuse/wire it as the feature-1
  master switch, or add a clean new `core.*` boolean and repurpose/remove the placeholder? (Removing a
  setting = non-additive migration, Ask-first.)
- **D2 — Precedence when both features are ON.** Proposed: memory > system > global. Confirm, or should
  the system value win when it is newer?
- **D3 — macOS hiding strategy.** Accept leading-dot name-based hiding (with a listing filter), given
  attribute hiding is unavailable off-Windows?
- **D4 — Scope of feature 2 decoding.** Which OS fields do we map on day 1 — just view mode + sort, or
  also group-by / columns / icon size (the harder binary decodes)?
- **D5 — Does feature 1 also remember *manual icon positions* / window bounds, or only the enumerated
  view settings?** Manual positions are the messiest to model and store.
