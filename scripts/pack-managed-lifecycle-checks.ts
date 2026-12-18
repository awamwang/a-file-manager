// SPDX-License-Identifier: GPL-3.0-or-later
/** 托管依赖页面生命周期：纯匹配与「刚拉起」判定。 */
import assert from "node:assert/strict";
import {
  managedPackJustSpawned,
  managedPackNeedsEnsure,
  matchManagedPackRecord,
  type ManagedPackRecord,
} from "../src/state/packManagedLifecycleCore.ts";

const rows: ManagedPackRecord[] = [
  {
    id: "awam.knowledge",
    packId: "awam.knowledge",
    mode: "managed",
    baseUrl: "http://127.0.0.1:18790",
    health: "healthy",
  },
  {
    id: "awam.tool-runtime",
    packId: "awam.tool-runtime",
    mode: "config",
    baseUrl: "http://127.0.0.1:18778",
    health: "starting",
    spawnedPid: 4242,
  },
];

assert.equal(matchManagedPackRecord(rows, "awam.knowledge")?.mode, "managed");
assert.equal(matchManagedPackRecord(rows, "awam.tool-runtime")?.spawnedPid, 4242);
assert.equal(matchManagedPackRecord(rows, "awam.missing"), null);
assert.equal(managedPackJustSpawned(rows[1]!), true);
assert.equal(managedPackJustSpawned(rows[0]!), false);

// 打开页面自动连接启动判定：只对 managed 且非 healthy/starting 的记录触发 ensure。
assert.equal(managedPackNeedsEnsure(null), false, "no record (disabled pack) never ensures");
assert.equal(managedPackNeedsEnsure(rows[0]!), false, "healthy record already connected");
assert.equal(managedPackNeedsEnsure(rows[1]!), false, "starting waits for convergence");
assert.equal(managedPackNeedsEnsure({ ...rows[1]!, health: "healthy" }), false);
assert.equal(managedPackNeedsEnsure({ ...rows[0]!, health: "unhealthy" }), true);
assert.equal(managedPackNeedsEnsure({ ...rows[0]!, health: "unknown" }), true);
assert.equal(
  managedPackNeedsEnsure({ ...rows[0]!, health: "unhealthy", mode: "config" }),
  false,
  "config mode is not auto-spawned by AFM",
);

console.log("pack-managed-lifecycle-checks OK");
