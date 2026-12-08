// SPDX-License-Identifier: GPL-3.0-or-later
/** Pack 配置 folder kind：与 string 相同的 coerce / normalize / 空值语义。 */
import assert from "node:assert/strict";
import {
  coerceForInput,
  diffChangedKeys,
  isEmptyValue,
  normalizeForSave,
  type ConfigRowLike,
} from "../src/state/extensionConfigCore.ts";

const folderRow: ConfigRowLike = {
  id: "data-root",
  kind: "folder",
  settingKey: "power.awamKnowledgeDataRoot",
  packId: "awam.knowledge",
  packName: "knowledge",
};

assert.equal(coerceForInput(folderRow, "C:\\notes\\data"), "C:\\notes\\data");
assert.equal(coerceForInput(folderRow, null), "");
assert.equal(normalizeForSave(folderRow, "  C:\\notes\\data  "), "C:\\notes\\data");
assert.equal(isEmptyValue(folderRow, "   "), true);
assert.equal(isEmptyValue(folderRow, "C:\\notes\\data"), false);

assert.deepEqual(
  diffChangedKeys(
    [folderRow],
    { "power.awamKnowledgeDataRoot": "C:\\new" },
    { "power.awamKnowledgeDataRoot": "C:\\old" },
  ),
  ["power.awamKnowledgeDataRoot"],
);

console.log("extension-config-folder-kind-checks OK");