// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import {
  baseName,
  createdPaths,
  dirsAffectedByUndo,
  isContaminated,
  committedUndoPlan,
  moveUndoRecord,
  parentDir,
  popRecord,
  pushRecord,
  renameUndoRecord,
  restoreMovedItems,
  type Fingerprint,
  type UndoRecord,
} from "../src/state/fileUndo/stack.ts";
import { BUILTIN_SHORTCUTS, resolveDispatchMap } from "../src/shortcuts/registry.ts";
import { chordKey } from "../src/shortcuts/chord.ts";

assert.equal(parentDir("C:\\Temp\\afm-fixture\\a\\b.txt"), "C:\\Temp\\afm-fixture\\a");
assert.equal(parentDir("D:\\one.txt"), "D:\\");
assert.equal(parentDir("/one.txt"), "/");
assert.equal(parentDir("/Users/a/one.txt"), "/Users/a");
assert.equal(baseName("C:\\Temp\\afm-fixture\\a\\b.txt"), "b.txt");

const rename = renameUndoRecord("C:\\Temp\\afm-fixture\\a\\old.txt", "C:\\Temp\\afm-fixture\\a\\new.txt");
assert.equal(rename.kind, "rename");
if (rename.kind === "rename") {
  assert.equal(rename.previousName, "old.txt");
  assert.equal(rename.currentPath, "C:\\Temp\\afm-fixture\\a\\new.txt");
}

const move = moveUndoRecord([
  { kind: "moved", from: "C:\\Temp\\afm-fixture\\src\\a.txt", to: "D:\\Temp\\afm-fixture\\dst\\a.txt" },
  { kind: "moved", from: "C:\\Temp\\afm-fixture\\src\\b.txt", to: "D:\\Temp\\afm-fixture\\dst\\b.txt" },
]);
assert.equal(move.kind, "move");
if (move.kind === "move") {
  assert.equal(parentDir(move.items[0]!.from), "C:\\Temp\\afm-fixture\\src");
  assert.equal(move.items[1]?.to, "D:\\Temp\\afm-fixture\\dst\\b.txt");
}

assert.deepEqual(createdPaths([]), []);
assert.deepEqual(createdPaths([
  { kind: "created", from: "A", to: "A" },
  { kind: "replaced", from: "B", to: "C" },
  { kind: "created", from: "D", to: "E" },
  { kind: "moved", from: "F", to: "G" },
]), ["E"]);
assert.deepEqual(createdPaths([
  { kind: "created", from: "A", to: "B" },
  { kind: "replaced", from: "C", to: "B" },
]), []);
assert.deepEqual(committedUndoPlan(undefined), { moves: [], created: [] });
assert.deepEqual(committedUndoPlan([]), { moves: [], created: [] });
assert.deepEqual(
  committedUndoPlan([
    { kind: "moved", from: "C:\\Temp\\afm-fixture\\src\\a.txt", to: "D:\\Temp\\afm-fixture\\dst\\a.txt" },
  ]),
  {
    moves: [{ kind: "moved", from: "C:\\Temp\\afm-fixture\\src\\a.txt", to: "D:\\Temp\\afm-fixture\\dst\\a.txt" }],
    created: [],
  },
);
assert.deepEqual(
  committedUndoPlan([
    { kind: "created", from: "C:\\Temp\\afm-fixture\\src\\b.txt", to: "D:\\Temp\\afm-fixture\\dst\\b.txt" },
    { kind: "replaced", from: "C:\\Temp\\afm-fixture\\src\\c.txt", to: "D:\\Temp\\afm-fixture\\dst\\c.txt" },
  ]),
  { moves: [], created: ["D:\\Temp\\afm-fixture\\dst\\b.txt"] },
);
const committed = [
  { kind: "moved", from: "D:/B/two.txt", to: "E:/out/two - Copy.txt" },
  { kind: "moved", from: "D:/work/photos/one.jpg", to: "E:/photos/one.jpg" },
  { kind: "moved", from: "D:/work/photos/sub/two.jpg", to: "E:/photos/sub/two.jpg" },
] as const;
const pending = moveUndoRecord(committed);
assert.deepEqual(pending.items, committed);
const restored: string[] = [];
const failed = await restoreMovedItems(pending.items, async (from, to) => {
  restored.push(`${from} => ${to}`);
  return { ok: restored.length === 1, paths: [to], error: null };
});
assert.equal(failed.ok, false);
assert.deepEqual(restored, [
  "E:/photos/sub/two.jpg => D:/work/photos/sub/two.jpg",
  "E:/photos/one.jpg => D:/work/photos/one.jpg",
]);
assert.deepEqual(pending.items, committed.slice(0, 2));
const retried = await restoreMovedItems(pending.items, async (_, to) => ({ ok: true, paths: [to], error: null }));
assert.deepEqual(retried.paths, ["D:/work/photos/one.jpg", "D:/B/two.txt"]);
assert.equal(pending.items.length, 0);

assert.deepEqual(dirsAffectedByUndo(rename), ["C:\\Temp\\afm-fixture\\a"]);
assert.deepEqual(dirsAffectedByUndo(move), [
  "D:\\Temp\\afm-fixture\\dst",
  "C:\\Temp\\afm-fixture\\src",
]);
assert.deepEqual(
  dirsAffectedByUndo({
    kind: "copy",
    createdPaths: ["C:\\Temp\\afm-fixture\\a\\copy.txt"],
  }),
  ["C:\\Temp\\afm-fixture\\a"],
);
assert.deepEqual(
  dirsAffectedByUndo({ kind: "create", path: "C:\\Temp\\afm-fixture\\a\\x.txt" }),
  ["C:\\Temp\\afm-fixture\\a"],
);
assert.deepEqual(
  dirsAffectedByUndo({
    kind: "delete",
    originalPaths: ["C:\\Temp\\afm-fixture\\a\\gone.txt"],
  }),
  ["C:\\Temp\\afm-fixture\\a"],
);

let stack = pushRecord([], rename);
stack = pushRecord(stack, { kind: "create", path: "C:\\Temp\\afm-fixture\\a\\x.txt" });
assert.equal(stack.length, 2);
const popped = popRecord(stack);
assert.equal(popped.record?.kind, "create");
assert.equal(popped.stack.length, 1);

// UN-006 (已拍板 2026-11-23): consecutive Ctrl+Z must unwind in strict reverse
// (LIFO) order. The stack is the real one production drives (pushRecord appends,
// popRecord returns the last). Each pop must reveal the immediately-earlier
// record so the *next* Ctrl+Z keeps unwinding until the stack is empty — i.e. an
// undo of op N never blocks the undo of op N-1. This pins copy→remove, move→back,
// rename→original, create→delete, recycle-delete→restore happening last-to-first.
let seq: UndoRecord[] = [];
seq = pushRecord(seq, { kind: "copy", createdPaths: ["C:\\Temp\\afm-fixture\\a\\note - Copy.txt"] });
seq = pushRecord(seq, { kind: "create", path: "C:\\Temp\\afm-fixture\\a\\New folder" });
seq = pushRecord(
  seq,
  renameUndoRecord("C:\\Temp\\afm-fixture\\a\\old.txt", "C:\\Temp\\afm-fixture\\a\\new.txt"),
);
seq = pushRecord(
  seq,
  moveUndoRecord([{kind: "moved", from: "C:\\Temp\\afm-fixture\\src\\x.bin", to: "D:\\Temp\\afm-fixture\\dst\\x.bin"}]),
);
seq = pushRecord(seq, { kind: "delete", originalPaths: ["C:\\Temp\\afm-fixture\\a\\gone.txt"] });

const unwind: Array<UndoRecord["kind"]> = [];
for (;;) {
  const step = popRecord(seq);
  if (!step.record) break;
  unwind.push(step.record.kind);
  seq = step.stack;
}
assert.deepEqual(
  unwind,
  ["delete", "move", "rename", "create", "copy"],
  "Ctrl+Z ×n must undo last→first, each action reversible in turn",
);
assert.equal(seq.length, 0, "fully drained — no record is stranded by an earlier undo");

const winners = resolveDispatchMap(BUILTIN_SHORTCUTS);
assert.equal(winners.get(chordKey({ ctrl: true, key: "z" }))?.id, "navigator.undo");

// UN-008 (已拍板 2026-11-22): an undo whose target was rewritten by a foreign
// program must be refused. Only a real change (still-present path, different
// size/mtime) counts — no baseline, a vanished path, or an unchanged file must
// never block the undo.
const fp = (size: number, modifiedMs: number): Fingerprint => ({ size, modifiedMs });
assert.equal(isContaminated(undefined, [fp(1, 1)]), false, "no baseline captured → undo proceeds");
assert.equal(isContaminated([], [fp(1, 1)]), false, "empty baseline → undo proceeds");
assert.equal(isContaminated([null], [fp(1, 1)]), false, "unreadable baseline → undo proceeds");
assert.equal(isContaminated([fp(1, 1)], [fp(1, 1)]), false, "identical fingerprints → not contaminated");
assert.equal(isContaminated([fp(1, 1)], [null]), false, "path vanished externally → delete path handles it");
assert.equal(isContaminated([fp(1, 1)], [fp(2, 1)]), true, "size drift → contaminated");
assert.equal(isContaminated([fp(1, 1)], [fp(1, 2)]), true, "mtime drift → contaminated");
assert.equal(
  isContaminated([fp(1, 1), null], [fp(1, 1), fp(9, 9)]),
  false,
  "per-path: only the captured baselines are compared",
);
assert.equal(
  isContaminated([fp(1, 1), fp(2, 2)], [fp(1, 1), fp(3, 2)]),
  true,
  "one drifted path is enough to refuse",
);

console.log("file-undo checks OK (AIA-192 / FIL-61 / UN-006 reverse-order multi-undo / UN-008 contamination).");
