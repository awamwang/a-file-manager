// SPDX-License-Identifier: GPL-3.0-or-later
//
// Baseline gate (ADR 0025): managed-sidecar lifetime supervision.
// A sidecar is spawned detached; without a process group + exit hook it
// survives AFM, holds the loopback port, and the next launch attaches to the
// orphan (spawnedPid=null) so restart-on-save silently stops working. Pin the
// full chain so a future edit cannot drop any link:
//   spawn → configure_command(process_group(0)) → adopt_child → registry →
//   exit hook → terminate_all → group signal.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const lifecycle = read("src-tauri/src/sidecar_lifecycle.rs");
const sidecar = read("src-tauri/src/tool_runtime/sidecar.rs");
const lib = read("src-tauri/src/lib.rs");
const cargo = read("src-tauri/Cargo.toml");
const winJob = read("src-tauri/src/win_job.rs");

// 1. Module exists and is registered in the crate root.
assert.match(lib, /mod sidecar_lifecycle;/, "sidecar_lifecycle module must be declared in lib.rs");

// 2. Unix spawn isolates the child into its own process group.
assert.match(lifecycle, /pub fn configure_command/, "configure_command entry point must exist");
assert.match(
  lifecycle,
  /_cmd\.process_group\(0\)/,
  "Unix must spawn the sidecar as its own process-group leader (process_group(0))",
);

// 3. Adoption records the group on Unix and keeps the Windows job assignment.
assert.match(lifecycle, /pub fn adopt_child/, "adopt_child entry point must exist");
assert.match(
  lifecycle,
  /crate::win_job::assign_child_to_kill_on_close_job\(child\)/,
  "Windows adoption must still assign the child to the KILL_ON_JOB_CLOSE job",
);
assert.match(lifecycle, /register_group\(child\.id\(\) as i32\)/, "Unix must register the child's pgid");
assert.match(winJob, /KILL_ON_JOB_CLOSE/, "Windows job object must stay intact");

// 4. Exit teardown: drain registry + SIGTERM then SIGKILL to the whole group.
assert.match(lifecycle, /pub fn terminate_all/, "terminate_all entry point must exist");
assert.match(lifecycle, /fn drain_registered/, "registry must be drained (idempotent)");
// signal_group(pid, sig) does kill(-pgid, sig); the two signals are passed at
// the call sites, so pin both the negative-pid kill and each signal constant.
assert.match(lifecycle, /libc::kill\(-pgid, sig\)/, "must signal the whole process group (negative pid)");
assert.match(lifecycle, /signal_group\(pgid, libc::SIGTERM\)/, "must SIGTERM the process group");
assert.match(lifecycle, /signal_group\(pgid, libc::SIGKILL\)/, "must SIGKILL the process group");
assert.match(lifecycle, /TERM_GRACE/, "a grace window must exist between TERM and KILL");
assert.match(cargo, /\[target\.'cfg\(unix\)'\.dependencies\]/, "Unix target deps section must exist");
assert.match(cargo, /libc = "0\.2"/, "libc must be a direct dependency for killpg");

// 5. Spawn path actually calls both lifecycle hooks (BE wiring).
assert.match(sidecar, /sidecar_lifecycle::configure_command\(&mut cmd\)/, "spawn must configure the process group before spawn()");
assert.match(sidecar, /sidecar_lifecycle::adopt_child\(&child\)/, "spawn must adopt the child after spawn()");
assert.ok(
  !/win_job::assign_child_to_kill_on_close_job\(&child\)/.test(sidecar),
  "raw win_job call in sidecar.rs must be replaced by the cross-platform adapter",
);
// Ordering: configure before spawn, adopt after spawn — otherwise the group
// registration never sees the real pid.
const cfg = sidecar.indexOf("configure_command");
const spawn = sidecar.indexOf("cmd.spawn()");
const adopt = sidecar.indexOf("adopt_child");
assert.ok(cfg > 0 && spawn > cfg && adopt > spawn, "configure_command → spawn → adopt_child order must hold");

// 6. Exit hook calls terminate_all on real exit (not on window-hide/tray).
assert.match(
  lib,
  /RunEvent::Exit \| tauri::RunEvent::ExitRequested \{ \.\. \}/,
  "exit hook must match real exit events",
);
const exitBlock = lib.slice(
  lib.indexOf("system_tray::destroy_system_tray(app_handle);"),
);
assert.match(
  exitBlock.slice(0, 400),
  /sidecar_lifecycle::terminate_all\(\)/,
  "exit hook must tear down sidecar process groups",
);

// 7. Cargo behavioural test is present (real process, not a fake).
assert.match(lifecycle, /#\[test\]/, "cargo test must cover the lifecycle behaviour");
assert.match(
  lifecycle,
  /libc::getpgid\(pid\)/,
  "test must verify the child really leads its own process group",
);

console.log("sidecar lifecycle OK (process group + registry + exit hook + Windows job kept).");
