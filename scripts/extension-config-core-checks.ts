// SPDX-License-Identifier: GPL-3.0-or-later
/** 扩展配置纯计算：coerce / normalize / diff / 分组。 */
import assert from "node:assert/strict";
import {
  coerceForInput,
  diffChangedKeys,
  groupConfigRows,
  isEmptyValue,
  isManagedMode,
  normalizeForSave,
  type ConfigRowLike,
} from "../src/state/extensionConfigCore.ts";

const urlRow: ConfigRowLike = {
  id: "url",
  kind: "string",
  settingKey: "power.awamGatewayUrl",
  packId: "awam.file-gateway",
  packName: "gateway",
};
const flagRow: ConfigRowLike = {
  id: "flag",
  kind: "boolean",
  settingKey: "power.providerPreloadKnowledge",
  packId: "awam.knowledge",
  packName: "knowledge",
};

assert.equal(normalizeForSave(urlRow, " http://127.0.0.1:18787/ "), "http://127.0.0.1:18787");
assert.equal(coerceForInput(flagRow, true), true);
assert.equal(coerceForInput(flagRow, "yes"), false);
assert.equal(isEmptyValue(urlRow, "  "), true);
assert.equal(isEmptyValue(flagRow, false), false);
assert.equal(isManagedMode("managed"), true);
assert.equal(isManagedMode("config"), false);

assert.deepEqual(
  diffChangedKeys(
    [urlRow, flagRow],
    {
      "power.awamGatewayUrl": "http://127.0.0.1:18787/",
      "power.providerPreloadKnowledge": true,
    },
    {
      "power.awamGatewayUrl": "http://127.0.0.1:18787",
      "power.providerPreloadKnowledge": false,
    },
  ),
  ["power.providerPreloadKnowledge"],
);

const groups = groupConfigRows([urlRow, flagRow]);
assert.equal(groups.length, 2);
assert.equal(groups[0]!.packId, "awam.file-gateway");
assert.equal(groups[1]!.items[0]!.id, "flag");

console.log("extension-config-core-checks OK");
