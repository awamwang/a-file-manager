// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import {
  closeablePids,
  hasActionableLocks,
  type LockHolder,
} from "../src/state/unlock.ts";

const holder = (patch: Partial<LockHolder>): LockHolder => ({
  pid: 100,
  name: "App",
  exePath: "C:/App/app.exe",
  serviceShortName: null,
  appType: "application",
  restartable: false,
  lockedFiles: [],
  ...patch,
});

assert.deepEqual(closeablePids([]), []);
assert.deepEqual(closeablePids([holder({ pid: 300 }), holder({ pid: 100 })]), [100, 300]);
// 服务与关键系统 PID 不允许在这里关闭。
assert.deepEqual(
  closeablePids([
    holder({ pid: 4 }),
    holder({ pid: 200, appType: "service" }),
    holder({ pid: 300 }),
    holder({ pid: 300 }),
  ]),
  [300],
);
assert.equal(hasActionableLocks([]), false);
assert.equal(hasActionableLocks([holder({ pid: 200, appType: "service" })]), false);
assert.equal(hasActionableLocks([holder({ pid: 4 })]), false);
assert.equal(hasActionableLocks([holder({ pid: 301 })]), true);
console.log("unlock flow pure checks OK.");
