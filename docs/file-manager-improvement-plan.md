# File manager improvement plan

Review baseline: `11f2ea5` (2026-12-21). Keep Vue, Tauri, Rust, the existing
work-group model and the extension boundary. Prioritize file integrity over
throughput, then consolidate the actions that expose those guarantees.

## 1. File integrity and recovery

- [x] **S1** Separate paths for selection from items actually created. A self
    replacement must never authorize deleting the original on Ctrl+Z or Abort.
    Landed: `FileOpsResult.changes` records committed created/moved/replaced pairs;
    `paths` stays the selection list. Self-paste Replace is a no-op with an empty
    change list. Abort deletes `createdPaths(changes)`, not selection paths.
- [x] **S2** Replace on rename without first unlinking the destination. A failed
  commit must leave both originals intact. Do not promise version recovery
  without an actual backup.
    Landed: rename parks the destination, renames, and restores the backup if the
    commit fails. The backup is deleted after success, so replace-rename is not
    recorded for undo.
- [x] **S3** Record exact source/destination pairs for committed moves, including
  skipped siblings, generated names and directory merges. Resume undo after
  partial failure without repeating committed work.
    Landed: move undo restores committed `from`/`to` pairs in reverse through
    `file_ops_undo_move`, and a failed restore keeps the unrestored suffix.
- [x] **S4** Report partial deletions and interrupted merges. Reconcile undo,
  task history and listings against committed changes, not requested counts.
    Landed: delete returns the successful prefix; transfer failures refresh from
    committed changes; task history stores committed destinations. A failed or
    cancelled batch records the items still on disk. Copies removed by abort
    rollback stay out of undo (UN-009). Rename replace stays non-undoable.
- [x] **S5** Define one directory-link policy for planning, copying and verification.
  Exercise junctions, cycles, broken links and cross-volume source cleanup.
    Landed: copy, fingerprint and progress follow directory links (TR-203) and
    stop when the same real directory is re-entered (TR-204). A broken junction
    fails without creating the destination. Existing cross-volume staging tests
    still cover source cleanup; the two-volume fixtures stay `#[ignore]`.

## 2. Responsiveness

- [x] **P1** Reuse locale comparators. Check folder-first ordering, case, accents,
  mixed scripts and drill-through relative names before changing sort ownership.
    Landed: `navigatorSort` reuses one `Intl.Collator`. The sort/group gate still
    covers folder ordering and grouping. Drill relative-name ordering was not
    given a new measured case.
- [x] **P2** Avoid recursive size computation for same-volume renames; make
  preflight and chunked staging cancellable. Preserve safe-stop merge semantics.
    Landed: same-volume moves skip the byte preflight; preflight and chunk copy
    observe cancel. Merge cancel remains a safe stop and is not un-merged.
- [ ] **P3** Keep preview, conflict checks and undo metadata off the UI thread.
  Measure rapid selection changes and slow-storage behavior.
    Partial: `preview_load`, name-conflict and fingerprint commands run on
    `spawn_blocking`, and stale preview loads are dropped. Rapid-selection and
    slow-storage measurement is not done.
- [x] **P4** Invalidate active listings on external changes, coalesce bursts,
  mark inactive paths dirty and preserve scroll/selection. Keep F5 as fallback.
    Landed for visible Windows folders, including UNC and mapped drives.
    Paths that cannot be watched re-list every few seconds while visible.
    Non-Windows still uses focus refresh and F5.

## 3. Architecture

- [x] **A1** Resolve keyboard commands against the active pane. Ignore stale
  secondary responses including loading/error transitions.
- [ ] **A2** Share transfer receipts across paste, context menus and drag/drop.
  Separate pane sessions, operation coordination and listing invalidation
  incrementally rather than rewriting the shell.
    Partial: paste, the context menu and drag/drop finish through `afterTransfer`.
    Pane session extraction is limited to selection and navigation-sequence
    helpers. `NavigatorView` is still the coordinator.

## 4. Explorer workflows

- [x] **F1** Distinguish empty, unsupported, failed and truncated searches.
  Do not present the fallback stub as a successful index query.
- [ ] **F2** Profile work-group restoration and the pre-mount extension wait;
  preserve extension deep links and isolate unavailable dependencies.
    Not started. Needs a release-build measurement, not a code guess.
- [ ] **F3** Evaluate pane comparison, resumable tasks, remote search and
  Windows integration separately from correctness fixes.
    Not started. These are product choices, not correctness fixes.

## Measurement and verification

Use [S1–S7](perf-baseline.md) on the same machine and release build. Separate
enumeration, IPC, sorting and first interactive paint. Track P50/P95 for cold
and warm runs, including 5k/20k/50k entries. The review's 20k sorted-name
measurement (122.86 ms in Node 22.22.2) is a microbenchmark, not UI latency.
Provisional goals on a local SSD: 1 s startup, 100 ms normal folder, 300 ms
10k folder, 50 ms warm tab, 60 fps scrolling, 500 ms external update/cancel.
Keep deterministic regression cases in the [coverage ledger](external-behavior-baseline-coverage.md);
desktop and real-network validation require separate approval.
