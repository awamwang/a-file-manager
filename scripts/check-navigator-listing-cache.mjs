// SPDX-License-Identifier: GPL-3.0-or-later
/** FIL-58: large-dir listing LRU + fresh short-circuit for tab switch. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const browse = readFileSync(join(root, "src/state/navigatorBrowse.ts"), "utf8");
const cache = readFileSync(join(root, "src/state/navigatorListingCache.ts"), "utf8");
const view = readFileSync(join(root, "src/views/NavigatorView.vue"), "utf8");
const showHidden = readFileSync(join(root, "src/state/showHidden/index.ts"), "utf8");

assert.ok(cache.includes("LISTING_CACHE_MAX_ENTRIES"));
assert.ok(cache.includes("LISTING_CACHE_FRESH_MS"));
assert.ok(cache.includes("putCachedListing"));
assert.ok(cache.includes("isListingCacheFresh"));
const backend = readFileSync(join(root, "src-tauri/src/navigator/mod.rs"), "utf8");
assert.ok(view.includes('invoke("navigator_watch_listings"'));
assert.match(backend, /#\[tauri::command\]\s*pub fn navigator_watch_listings\(/);
assert.ok(readFileSync(join(root, "src-tauri/src/lib.rs"), "utf8").includes("navigator::navigator_watch_listings,"));
const nativeWatch = readFileSync(join(root, "src-tauri/src/navigator/watch.rs"), "utf8");
assert.ok(nativeWatch.includes("ReadDirectoryChangesW("));
assert.ok(nativeWatch.includes("CreateFileW("));
assert.ok(nativeWatch.includes("CancelIoEx("));
assert.ok(nativeWatch.includes("WaitForMultipleObjects("));
assert.ok(nativeWatch.includes("REMOTE_BUFFER_BYTES: usize = 64 * 1024"));
assert.ok(nativeWatch.includes("\\\\?\\UNC\\"));
assert.match(
  nativeWatch,
  /ReadDirectoryChangesW\([\s\S]*?dir\.recursive,/,
  "subtree watch must follow the recursive flag used by drill-through and folder search",
);
assert.ok(nativeWatch.includes("watch_until_stopped"), "failed watches must retry and re-announce");
assert.ok(view.includes("reconcileVisibleListings"), "returning to the navigator must re-list visible folders");
assert.ok(view.includes("listingWatchNeedsSubtree"), "watch recursion must follow drill and folder search");
assert.ok(view.includes("{ paths, recursive, onChange: channel }"), "watch invoke must pass recursive");
const flush = view.split("async function flushListingChanges")[1].split("\n}")[0];
assert.ok(flush.includes('refreshDrill("primary")'));
assert.ok(flush.includes('refreshDrill("secondary")'));
assert.ok(flush.includes("primaryDrill.enabled.value"));
assert.ok(view.includes("function keepVisibleSelection"));
assert.ok(view.includes("selectionInPane(activeOrderedPaths.value, selectedPaths.value)"));
assert.ok(view.includes("markListingDirty(path)"));
assert.ok(view.includes("new Channel<string>"));
assert.ok(view.includes("watchVisibleListings([])"));
assert.ok(view.includes("renamingPath.value || marquee.value"));
assert.ok(nativeWatch.includes("QUIET_MS: u32 = 250"));
assert.ok(nativeWatch.includes("MAX_COALESCE_MS: u32 = 1_000"));
const flushBody = view.split("async function flushListingChanges")[1].split("\n}")[0];
assert.ok(flushBody.includes("listLoading.value"), "primary refresh waits only for the primary listing");
assert.ok(flushBody.includes("secondaryLoading.value"), "secondary refresh waits only for the secondary listing");
assert.ok(
  !flushBody.includes("listLoading.value || secondaryLoading.value"),
  "one pane loading must not block the other pane",
);
const background = browse.split("export async function refreshChangedListing")[1].split("\n}")[0];
assert.ok(background.includes('invoke<NavigatorListingWire>("navigator_list"'));
assert.ok(background.includes("sameLocalListing("));
assert.doesNotMatch(background, /navigateTo\(|navigateSecondary\(|clearSelection\(|applyFolderViewOnOpen\(/);

assert.ok(browse.includes("navigatorListingCache"));
assert.ok(browse.includes("bypassListingCache"));
assert.ok(browse.includes("putCachedListing"));
assert.ok(
  browse.includes("isListingCacheFresh"),
  "fresh cache must short-circuit navigator_list on tab revisit",
);
assert.ok(
  /refreshActiveListing[\s\S]*bypassListingCache:\s*true/.test(browse),
  "F5 refresh must bypass listing cache",
);
assert.ok(
  /reloadListingAfterMutation[\s\S]*bypassListingCache:\s*true/.test(browse),
  "FIL-60 mutation reload must bypass listing cache",
);
assert.ok(
  browse.includes("invalidateListingParents"),
  "FIL-60 cut/move must invalidate source parent listings",
);
assert.ok(
  browse.includes("changedListingPaths") && browse.includes("invalidateShellIconPaths"),
  "background/explicit re-list must invalidate shell icon cache for changed or added entries",
);

const menu = readFileSync(
  join(root, "src/components/navigator/NavigatorContextMenu.vue"),
  "utf8",
);
assert.ok(
  view.includes("afterFileMutation"),
  "NavigatorView mutation refresh must use afterFileMutation",
);
assert.ok(
  menu.includes("afterFileMutation"),
  "Context menu mutation refresh must use afterFileMutation",
);

const mutation = readFileSync(join(root, "src/state/fileMutation.ts"), "utf8");
assert.ok(
  mutation.includes("reloadListingAfterMutation"),
  "FIL-61 hook must call reloadListingAfterMutation (bypass cache)",
);
assert.ok(
  mutation.includes("invalidateListingParents"),
  "FIL-61 hook must support invalidateListingParents",
);

const dnd = readFileSync(join(root, "src/state/dnd/surface.ts"), "utf8");
assert.ok(
  dnd.includes("await afterTransfer(result, destPath, dualPaneEnabled.value)") &&
    /function afterTransfer\([\s\S]*?await afterFileMutation\(/.test(mutation),
  "drop must refresh via afterFileMutation",
);
assert.ok(
  /invalidateDirs:\s*\[destDir\]/.test(mutation),
  "drop must invalidate destination listing cache",
);
assert.ok(
  mutation.includes('if (kind === "moved" || kind === "movedReplace") affected.add(from)') &&
    mutation.includes("invalidateEntryPaths: [...affected]"),
  "move-drop must invalidate source parent listings",
);

assert.ok(
  view.includes("gridVirtualPaddingStyle"),
  "icon/tiles window uses padding offsets",
);
assert.ok(
  !view.includes("isGridIconOrTilesMode"),
  "icon/tiles virtualization re-enabled (FIL-58)",
);
assert.ok(
  view.includes("content-visibility: auto") || view.includes("content-visibility:auto"),
  "icon cells hint browser to skip offscreen work",
);

assert.ok(
  showHidden.includes("clearListingCache"),
  "showHidden toggle must drop listing cache",
);

const registerUrl = pathToFileURL(join(root, "scripts/register-ts-resolve.mjs")).href;
const unit = spawnSync(
  process.execPath,
  [
    "--import",
    registerUrl,
    "--experimental-strip-types",
    join(root, "scripts/navigator-listing-cache-checks.ts"),
  ],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "navigator-listing-cache-checks must pass");

console.log("navigator listing cache checks OK (FIL-58)");
