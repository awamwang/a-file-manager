// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 知识搜索命中 + 文档弹窗的绝对路径基线（ADR 0017 / 0029，2026-12-08）。
 * 任一处退回手写 `${root}\${rel}` 都会让 macOS 上的图标与「在 AFM 中显示」静默失效。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const checks = spawnSync(
  process.execPath,
  ["--experimental-strip-types", join(root, "scripts/knowledge-doc-path-checks.ts")],
  { cwd: root, encoding: "utf8" },
);
if (checks.stdout) process.stdout.write(checks.stdout);
if (checks.stderr) process.stderr.write(checks.stderr);
assert.equal(checks.status, 0, "knowledge-doc-path pure checks failed");

const source = read("src/search/sources/knowledge.ts");
const dialog = read("src/components/knowledge/KnowledgeDocDialog.vue");
const helper = read("src/components/knowledge/docPath.ts");
assert.ok(helper.includes('from "../../state/fsPath.ts"'), "must reuse fsPath semantics");
assert.ok(helper.includes("joinFsPath(root, nativeRel)"), "must join through fsPath");
assert.ok(source.includes("knowledgeDocAbsPath"), "search hits must use the shared joiner");
assert.ok(dialog.includes("knowledgeDocAbsPath"), "doc dialog must use the shared joiner");
assert.ok(!/\$\{root\}\\/.test(source), "search must not hand-roll a backslash join");
assert.ok(
  !/\$\{docRoot\.value\}\\/.test(dialog),
  "dialog must not hand-roll a backslash join",
);

console.log("check-knowledge-doc-path: ok (FE behavior + both call sites).");
