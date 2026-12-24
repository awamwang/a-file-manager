// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Lock-release feature gate (Windows Restart Manager).
 *
 * Pins the contract that lets a failed delete explain "who is holding it" and
 * release the occupancy after explicit user confirmation:
 *   1. Backend: Restart Manager bindings, command registration, protection of
 *      self / system / service processes, and camelCase result fields that the
 *      frontend type expects;
 *   2. Frontend state: FE invoke names match the registered Tauri commands;
 *   3. Delete flow: right-click delete + shortcut delete route through
 *      `deleteWithRetry`, which detects locks on failure and offers unlock;
 *   4. Context menu: 「解除占用」 entry exists and is handled; Windows-gated;
 *   5. Dialogs: failure dialog (retry / cancel / unlock) and unlock confirm
 *      dialog (holder info + graceful → force confirmation) are mounted;
 *   6. i18n: every referenced `dialog.unlock*` / `contextMenu.releaseLocks` key
 *      exists in all 6 locales.
 *
 * Pure reads, offline. Run: node scripts/check-unlock.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const lockRs = read("src-tauri/src/file_ops/lock.rs");
const fileOpsMod = read("src-tauri/src/file_ops/mod.rs");
const libRs = read("src-tauri/src/lib.rs");
const cargo = read("src-tauri/Cargo.toml");
const unlockTs = read("src/state/unlock.ts");
const model = read("src/components/navigator/contextMenuModel.ts");
const menu = read("src/components/navigator/NavigatorContextMenu.vue");
const view = read("src/views/NavigatorView.vue");
const shell = read("src/components/shell/AppShell.vue");
const failureHost = read("src/components/shell/DeleteFailureDialogHost.vue");
const unlockHost = read("src/components/shell/UnlockDialogHost.vue");

// --- 1. backend ------------------------------------------------------------------------------
assert.ok(cargo.includes('"Win32_System_RestartManager"'), "Cargo.toml needs RestartManager feature");
for (const api of ["RmStartSession", "RmRegisterResources", "RmGetList", "RmEndSession"]) {
  assert.ok(lockRs.includes(api), `lock.rs must use Restart Manager API ${api}`);
}
assert.ok(lockRs.includes("fn find_lockers_core"), "lock.rs: find_lockers_core missing");
assert.ok(lockRs.includes("fn release_locks_core"), "lock.rs: release_locks_core missing");
assert.ok(lockRs.includes("fn force_unlock_core"), "lock.rs: force_unlock_core missing");
assert.ok(lockRs.includes("WM_CLOSE"), "graceful close must send WM_CLOSE");
assert.ok(lockRs.includes("TerminateProcess"), "force close must use TerminateProcess");
assert.ok(
  lockRs.includes("NtQuerySystemInformation") && lockRs.includes("DUPLICATE_CLOSE_SOURCE"),
  "force release (keep program running) must close remote file handles",
);
assert.ok(
  lockRs.includes("close_handles_for_files"),
  "force release must reuse close_handles_for_files",
);
assert.ok(
  lockRs.includes("PROCESS_QUERY_LIMITED_INFORMATION"),
  "force close must open process with query rights (for GetProcessTimes)",
);
assert.ok(
  lockRs.includes('app_type == "service"') && lockRs.includes("pid == self_pid"),
  "lock.rs must protect self, system pids and services",
);
assert.ok(fileOpsMod.includes("pub(crate) mod lock;"), "file_ops/mod.rs must declare lock module");
assert.ok(
  libRs.includes("file_ops::lock::file_ops_find_lockers"),
  "lib.rs must register file_ops_find_lockers",
);
assert.ok(
  libRs.includes("file_ops::lock::file_ops_release_locks"),
  "lib.rs must register file_ops_release_locks",
);
assert.ok(
  libRs.includes("file_ops::lock::file_ops_force_unlock"),
  "lib.rs must register file_ops_force_unlock",
);
// camelCase serde contract matches the TS LockHolder / ReleaseLocksResult / ForceUnlockResult types.
assert.ok(
  (lockRs.match(/rename_all = "camelCase"/g) ?? []).length >= 4,
  "LockHolder / LockersResult / ReleaseLocksResult / ForceUnlockResult must serialize camelCase",
);
for (const [rustField, tsField] of [
  ["locked_files", "lockedFiles"],
  ["exe_path", "exePath"],
  ["service_short_name", "serviceShortName"],
  ["app_type", "appType"],
  ["closed_pids", "closedPids"],
  ["closed_handles", "closedHandles"],
  ["remaining", "remaining"],
]) {
  assert.ok(lockRs.includes(rustField), `lock.rs field missing: ${rustField}`);
  assert.ok(unlockTs.includes(tsField), `unlock.ts type field missing: ${tsField}`);
}

// --- 2. frontend invoke parity ---------------------------------------------------------------
assert.ok(unlockTs.includes('invoke<LockersResult>("file_ops_find_lockers"'));
assert.ok(unlockTs.includes('invoke<ReleaseLocksResult>("file_ops_release_locks"'));
assert.ok(unlockTs.includes('invoke<ForceUnlockResult>("file_ops_force_unlock"'));
assert.ok(unlockTs.includes("deleteFailureOpen"));
assert.ok(unlockTs.includes("unlockDialogOpen"));
assert.ok(unlockTs.includes("function deleteWithRetry"));
assert.ok(unlockTs.includes("function runUnlockFlow"));
assert.ok(unlockTs.includes("function closeablePids"));
assert.ok(unlockTs.includes('appType === "service"'), "frontend must exclude services from closeable pids");
assert.ok(
  unlockTs.includes("hasActionableLocks(holders)"),
  "failure dialog unlock button must depend on actionable (non-service) locks",
);
assert.ok(
  unlockTs.includes("canUnlock: hasActionableLocks(holders)") &&
    unlockTs.includes("openDeleteFailureDialog(request)"),
  "failure dialog request must carry canUnlock",
);
assert.ok(
  unlockTs.includes('step: "graceful"') && unlockTs.includes('step: "force"'),
  "unlock flow must ask graceful first, then force confirmation",
);
assert.ok(
  unlockTs.includes('graceful === "unlockHandles"') && unlockTs.includes('force === "unlockHandles"'),
  "both unlock dialog steps must offer force release (keep program running)",
);
assert.ok(
  unlockTs.includes("function finishForceUnlock"),
  "force release result handling must be shared",
);

// --- 3. delete flow routes through deleteWithRetry -------------------------------------------
assert.ok(menu.includes("deleteWithRetry"), "context-menu delete must use deleteWithRetry");
assert.ok(view.includes("deleteWithRetry"), "shortcut delete must use deleteWithRetry");
assert.ok(!menu.includes("deleteEntries("), "context-menu must not bypass deleteWithRetry");
assert.ok(!view.includes("deleteEntries("), "NavigatorView must not bypass deleteWithRetry");

// --- 4. context menu entry -------------------------------------------------------------------
assert.ok(model.includes('| "releaseLocks"'), "ContextMenuActionId must include releaseLocks");
assert.ok(model.includes('id: "releaseLocks"'), "context menu model must emit releaseLocks item");
assert.ok(model.includes('labelKey: "contextMenu.releaseLocks"'));
assert.ok(model.includes('icon: "lock"'));
const windowsGate = '!options.caps?.os || options.caps.os === "windows"';
assert.ok(
  model.includes(windowsGate) &&
    model.indexOf(windowsGate) < model.indexOf('id: "releaseLocks"'),
  "releaseLocks item must be Windows-gated (kept when caps.os is unknown)",
);
assert.ok(menu.includes('case "releaseLocks"'), "context menu must handle releaseLocks");
assert.ok(menu.includes("runUnlockFlow"), "context menu must call runUnlockFlow");

// --- 5. dialogs mounted + semantics ----------------------------------------------------------
assert.ok(shell.includes("DeleteFailureDialogHost"));
assert.ok(shell.includes("UnlockDialogHost"));
assert.ok(failureHost.includes("resolveDeleteFailure('retry')"));
assert.ok(failureHost.includes("resolveDeleteFailure('cancel')"));
assert.ok(failureHost.includes("resolveDeleteFailure('unlock')"));
assert.ok(failureHost.includes("dialog.deleteFailedTitle"));
assert.ok(failureHost.includes("dialog.deleteFailedMessage"));
assert.ok(failureHost.includes('v-if="deleteFailureRequest?.canUnlock"'));
assert.ok(
  failureHost.includes("dialog.deleteFailedUnlockHolders") &&
    failureHost.includes("deleteFailureRequest?.holders?.length"),
  "failure dialog must name the locking programs when present",
);
assert.ok(unlockHost.includes("resolveUnlockDialog('cancel')"));
assert.ok(unlockHost.includes("resolveUnlockDialog('unlockHandles')"));
assert.ok(unlockHost.includes("resolveUnlockDialog(confirmChoice())"));
assert.ok(unlockHost.includes("dialog.unlockServiceBadge"), "service holders must be flagged in the dialog");
assert.ok(unlockHost.includes("holder.lockedFiles"), "dialog must show which files are held");
assert.ok(unlockHost.includes("unlockForceTitle"), "dialog must distinguish the force-close step");
assert.ok(
  unlockHost.includes("dialog.unlockConfirmHandles") &&
    unlockHost.includes("dialog.unlockHandlesWarning"),
  "dialog must offer the third option with an explicit risk warning",
);
assert.ok(unlockHost.includes("Escape"), "unlock dialog must cancel on Escape");
assert.ok(failureHost.includes("Escape"), "delete failure dialog must cancel on Escape");

// --- 6. i18n ---------------------------------------------------------------------------------
const LOCALES = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];
const requiredDialogKeys = [
  "deleteFailedTitle",
  "deleteFailedMessage",
  "deleteFailedUnlockHint",
  "deleteFailedUnlockHolders",
  "unlockRelease",
  "unlockTitle",
  "unlockForceTitle",
  "unlockMessage",
  "unlockMessageForce",
  "unlockServiceBadge",
  "unlockLockedFiles",
  "unlockCloseWarning",
  "unlockForceWarning",
  "unlockConfirmClose",
  "unlockConfirmForce",
  "unlockConfirmHandles",
  "unlockHandlesWarning",
  "unlockSuccess",
  "unlockNoLockers",
  "unlockStillLocked",
  "unlockFailed",
];
for (const loc of LOCALES) {
  const json = JSON.parse(read(`src/i18n/locales/${loc}.json`));
  assert.ok(json.contextMenu.releaseLocks, `contextMenu.releaseLocks missing in ${loc}`);
  for (const key of requiredDialogKeys) {
    assert.ok(json.dialog[key], `dialog.${key} missing in ${loc}`);
  }
}

// --- 7. pure behavior checks (closeablePids / hasActionableLocks) -----------------------------
const unit = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/unlock-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "unlock flow behavior checks failed");

console.log("lock-release (Windows Restart Manager) checks OK.");
