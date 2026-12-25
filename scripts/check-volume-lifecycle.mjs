// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0045 removable-volume lifecycle surface gate (ADR 0025 baseline).
 *
 * Pins the wiring that a rename would silently break (no compile error, no red test):
 * 1. FE↔BE command parity for `navigator_volume_info` / `navigator_eject_volume`
 *    (defined in navigator/mod.rs, registered in lib.rs, invoked by literal in FE);
 * 2. hotplug event constant parity: `VOLUMES_CHANGED_EVENT` in volume_watcher.rs ↔
 *    volumeLifecycle.ts, plus watcher spawn → listen → reloadDrives chain;
 * 3. platform capability + contract parity: `volume_eject` / `volumeEject`, adapters
 *    set it true, macOS no longer hardcodes every volume to `Fixed`, Windows refuses
 *    non-removable eject via `volume_kind_ejectable`;
 * 4. UI entries: Guide drive card eject button + FolderTree drive-root context menu,
 *    both routed through the confirm → OS eject → toast flow;
 * 5. six-locale copy with the `{name}` / `{reason}` placeholders intact;
 * 6. the cargo pure-logic / seam test names that back the behavior exist.
 *
 * Pure reads, offline. Native hotplug / eject against real hardware are hardware
 * probes and deliberately not part of the deterministic gate chain.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const watcher = read("src-tauri/src/navigator/volume_watcher.rs");
const navigatorMod = read("src-tauri/src/navigator/mod.rs");
const lib = read("src-tauri/src/lib.rs");
const platformMod = read("src-tauri/src/platform/mod.rs");
const windowsRs = read("src-tauri/src/platform/windows.rs");
const macosRs = read("src-tauri/src/platform/macos.rs");
const platformTs = read("src/config/platform.ts");
const lifecycleTs = read("src/state/volumeLifecycle.ts");
const guideStateTs = read("src/state/guide/index.ts");
const guideVue = read("src/components/navigator/NavigatorGuide.vue");
const folderTree = read("src/components/shell/FolderTree.vue");
const folderTreeBranch = read("src/components/shell/FolderTreeBranch.vue");
const appShell = read("src/components/shell/AppShell.vue");

const EVENT_NAME = "navigator:volumes-changed";

// --- 1. FE↔BE command parity -------------------------------------------------
const COMMANDS = ["navigator_volume_info", "navigator_eject_volume"];
for (const cmd of COMMANDS) {
  assert.ok(
    navigatorMod.includes(`pub async fn ${cmd}`),
    `navigator/mod.rs must define ${cmd}`,
  );
  assert.ok(
    lib.includes(`navigator::${cmd},`),
    `lib.rs must register ${cmd} in invoke_handler`,
  );
  assert.ok(
    lifecycleTs.includes(`"${cmd}"`),
    `volumeLifecycle.ts must invoke ${cmd} by literal name`,
  );
}

// --- 2. Event constant + spawn/listen chain ---------------------------------
assert.ok(
  watcher.includes(`pub const VOLUMES_CHANGED_EVENT: &str = "${EVENT_NAME}";`),
  `volume_watcher.rs must define VOLUMES_CHANGED_EVENT as ${EVENT_NAME}`,
);
assert.ok(
  lifecycleTs.includes(`export const VOLUMES_CHANGED_EVENT = "${EVENT_NAME}";`),
  "volumeLifecycle.ts must mirror VOLUMES_CHANGED_EVENT verbatim",
);
assert.ok(
  lifecycleTs.includes("listen(VOLUMES_CHANGED_EVENT") &&
    lifecycleTs.includes("reloadDrives"),
  "volumeLifecycle.ts must listen to the event and reload drives",
);
assert.ok(
  navigatorMod.includes("pub(crate) mod volume_watcher;"),
  "navigator/mod.rs must expose volume_watcher",
);
assert.ok(
  lib.includes("navigator::volume_watcher::spawn("),
  "lib.rs must start the volume watcher in setup",
);
assert.ok(
  appShell.includes("ensureVolumesWatchStarted()"),
  "AppShell must start the hotplug subscription",
);
assert.ok(
  guideStateTs.includes("export function reloadDrives(") &&
    guideStateTs.includes("drivesHydrate = null;"),
  "guide state must invalidate the drives single-flight cache on reload",
);
assert.ok(
  /KillTimer|DEBOUNCE|debounce/i.test(watcher) &&
    watcher.includes("WM_DEVICECHANGE") &&
    watcher.includes("GUID_DEVINTERFACE_VOLUME") &&
    watcher.includes("EVFILT_VNODE"),
  "watcher must use native events (Windows WM_DEVICECHANGE / macOS kqueue) with debounce",
);

// --- 3. Platform contract + adapters ----------------------------------------
assert.ok(platformMod.includes("pub volume_eject: bool,"), "Rust caps missing volume_eject");
assert.ok(platformTs.includes("volumeEject: boolean;"), "TS caps missing volumeEject");
assert.ok(platformTs.includes("volumeEject: false,"), "neutral caps missing volumeEject");
assert.ok(
  platformMod.includes("pub fn eject_volume(path: &str)") &&
    platformMod.includes("pub fn volume_info(path: &str)"),
  "platform/mod.rs must expose eject_volume / volume_info entry points",
);
for (const [name, src] of [
  ["windows.rs", windowsRs],
  ["macos.rs", macosRs],
]) {
  assert.ok(src.includes("caps.volume_eject = true"), `${name} must declare volume_eject`);
  assert.ok(src.includes("fn eject_volume(&self"), `${name} must implement eject_volume`);
  assert.ok(src.includes("fn volume_info(&self"), `${name} must implement volume_info`);
}
assert.ok(
  windowsRs.includes("CM_Request_Device_EjectW") &&
    windowsRs.includes("volume_kind_ejectable(") &&
    windowsRs.includes("IOCTL_STORAGE_GET_DEVICE_NUMBER"),
  "Windows eject must map volume → physical disk and call CM_Request_Device_EjectW",
);
assert.ok(
  macosRs.includes("diskutil") && macosRs.includes("is_removable()"),
  "macOS adapter must use diskutil eject and detect removable volumes",
);
assert.ok(
  !macosRs.includes("kind: VolumeKind::Fixed,"),
  "macOS must no longer hardcode every volume to Fixed",
);
assert.ok(
  platformMod.includes("fn volume_kind_ejectable(") &&
    platformMod.includes("VolumeKind::Removable | VolumeKind::Cdrom"),
  "only removable/CD-ROM volumes may be ejectable",
);

// --- 4. UI entries + confirm flow -------------------------------------------
assert.ok(
  guideVue.includes("guide-card-eject") &&
    guideVue.includes("canEjectDrive(") &&
    guideVue.includes("ejectVolumeWithConfirm(") &&
    guideVue.includes("volumeMeta("),
  "NavigatorGuide drive card must render the eject action and volume meta",
);
assert.ok(
  folderTree.includes(':drive="drive"'),
  "FolderTree must pass drive info to root branches",
);
assert.ok(
  folderTreeBranch.includes("@contextmenu=\"onTreeContextMenu\"") &&
    folderTreeBranch.includes("ejectVolumeWithConfirm(") &&
    folderTreeBranch.includes("guide.eject.action") &&
    folderTreeBranch.includes("canEjectDrive("),
  "FolderTreeBranch drive root must expose the safe-eject context menu",
);
assert.ok(
  lifecycleTs.includes("openConfirmDialog(") &&
    lifecycleTs.includes("toastSuccess(") &&
    lifecycleTs.includes("toastError(") &&
    lifecycleTs.includes("ejectingVolumePath"),
  "eject flow must confirm, toast success/error, and guard re-entry",
);
assert.ok(
  lifecycleTs.includes('invoke<VolumeInfo>("navigator_volume_info"') &&
    lifecycleTs.includes('invoke("navigator_eject_volume"'),
  "volumeLifecycle.ts must call both commands by literal",
);

// --- 5. Six-locale copy + placeholders -------------------------------------
const LOCALES = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];
for (const id of LOCALES) {
  const catalog = JSON.parse(read(`src/i18n/locales/${id}.json`));
  const eject = catalog?.guide?.eject;
  assert.ok(eject, `${id}: missing guide.eject block`);
  for (const key of ["action", "confirm", "message"]) {
    assert.ok(
      typeof eject[key] === "string" && eject[key].trim().length > 0,
      `${id}: guide.eject.${key} must be non-empty`,
    );
  }
  for (const key of ["actionLabel", "title", "success", "failed"]) {
    assert.ok(
      typeof eject[key] === "string" && eject[key].includes("{name}"),
      `${id}: guide.eject.${key} must keep the {name} placeholder`,
    );
  }
  assert.ok(
    eject.failed.includes("{reason}"),
    `${id}: guide.eject.failed must keep the {reason} placeholder`,
  );
  assert.ok(
    typeof catalog?.guide?.volumeRecycleSupported === "string" &&
      catalog.guide.volumeRecycleSupported.trim() &&
      typeof catalog?.guide?.volumeRecycleUnsupported === "string" &&
      catalog.guide.volumeRecycleUnsupported.trim(),
    `${id}: guide must carry volumeRecycleSupported / volumeRecycleUnsupported`,
  );
}

// --- 6. Cargo baseline anchors ----------------------------------------------
for (const [file, src, testName] of [
  ["volume_watcher.rs", watcher, "only_volume_arrival_and_removal_trigger_refresh"],
  ["platform/mod.rs", platformMod, "only_removable_and_cdrom_volumes_are_ejectable"],
  ["platform/mod.rs", platformMod, "volume_info_serializes_camel_case"],
  ["platform/windows.rs", windowsRs, "veto_reason"],
]) {
  assert.ok(src.includes(testName), `${file}: missing cargo baseline test ${testName}`);
}

console.log(
  `volume-lifecycle checks OK (${COMMANDS.length} commands, event ${EVENT_NAME}, ${LOCALES.length} locales, 2 OS adapters).`,
);
