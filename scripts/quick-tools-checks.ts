// SPDX-License-Identifier: GPL-3.0-or-later
// Behavioral unit for Quick Tools (ADR 0046): prefix detection / stripping /
// unique-copy naming / flatten helpers / dialog state machine / arrange undo
// record. Pinned by scripts/check-quick-tools.mjs.
import assert from "node:assert/strict";

const prefixMerge = await import("../src/state/quickTools/prefixMerge.ts");
const flatten = await import("../src/state/quickTools/flatten.ts");
const dialogs = await import("../src/state/quickTools/dialogs.ts");
const stack = await import("../src/state/fileUndo/stack.ts");

// ---- prefix split -----------------------------------------------------------
assert.deepEqual(prefixMerge.firstDelimiterPrefix("项目A_报告.docx"), {
  prefix: "项目A",
  delimiter: "_",
});
assert.deepEqual(prefixMerge.firstDelimiterPrefix("报告.final.docx"), {
  prefix: "报告",
  delimiter: ".",
});
assert.deepEqual(prefixMerge.firstDelimiterPrefix("P-2-x"), { prefix: "P", delimiter: "-" });
assert.deepEqual(prefixMerge.firstDelimiterPrefix("A B.txt"), { prefix: "A", delimiter: " " });
// first delimiter wins, even when another delimiter appears later
assert.deepEqual(prefixMerge.firstDelimiterPrefix("A_B-C.txt"), { prefix: "A", delimiter: "_" });
assert.equal(prefixMerge.firstDelimiterPrefix("readme.md")?.prefix, "readme");
assert.equal(prefixMerge.firstDelimiterPrefix("_hidden"), null, "leading delimiter → no prefix");
assert.equal(prefixMerge.firstDelimiterPrefix("plain"), null);
assert.deepEqual(prefixMerge.firstDelimiterPrefix("A_"), { prefix: "A", delimiter: "_" });

// ---- grouping ---------------------------------------------------------------
const entries = [
  { path: "p1", name: "项目A_需求.docx", kind: "file" },
  { path: "p2", name: "项目A_设计.pptx", kind: "file" },
  { path: "p3", name: "项目B_报价.xlsx", kind: "file" },
  { path: "p4", name: "项目B_合同.pdf", kind: "file" },
  { path: "p5", name: "readme.md", kind: "file" },
  { path: "p6", name: "单独_一个.txt", kind: "file" },
];
const groups = prefixMerge.detectPrefixGroups(entries);
assert.equal(groups.length, 2, "singletons and unprefixed entries stay out of groups");
assert.equal(groups[0].prefix, "项目A");
assert.equal(groups[0].entries.length, 2);
assert.equal(groups[0].folderName, "项目A", "prefix is the folder's full name");
assert.equal(groups[1].prefix, "项目B");
assert.equal(groups[1].entries.length, 2);
// case-sensitive: different casing forms separate prefixes (each singleton here → none)
assert.equal(
  prefixMerge.detectPrefixGroups([
    { path: "a", name: "项目A_1.txt", kind: "file" },
    { path: "b", name: "项目a_2.txt", kind: "file" },
  ]).length,
  0,
);
// folders take part like files
const withDir = prefixMerge.detectPrefixGroups([
  { path: "d", name: "组_素材", kind: "dir" },
  { path: "f", name: "组_说明.txt", kind: "file" },
]);
assert.equal(withDir.length, 1);
assert.equal(withDir[0].entries[0].kind, "dir");

// ---- stripping --------------------------------------------------------------
assert.equal(prefixMerge.stripCommonPrefix("项目A_报告.docx", "项目A"), "报告.docx");
assert.equal(prefixMerge.stripCommonPrefix("项目A-报告.docx", "项目A"), "报告.docx");
assert.equal(prefixMerge.stripCommonPrefix("项目A 报告.docx", "项目A"), "报告.docx");
assert.equal(prefixMerge.stripCommonPrefix("项目A.报告.docx", "项目A"), "报告.docx");
assert.equal(prefixMerge.stripCommonPrefix("A_", "A"), "A_", "never strip to an empty name");
assert.equal(prefixMerge.stripCommonPrefix("AB_x.txt", "A"), "AB_x.txt", "next char must be a delimiter");
assert.equal(prefixMerge.stripCommonPrefix("other_x.txt", "A"), "other_x.txt");

// ---- unique copy naming (mirrors Rust unique_dest_path) --------------------
assert.equal(prefixMerge.copyCandidateName("a.txt", 1), "a - Copy.txt");
assert.equal(prefixMerge.copyCandidateName("a.txt", 2), "a - Copy (2).txt");
assert.equal(prefixMerge.copyCandidateName("archive.tar.gz", 1), "archive.tar - Copy.gz");
assert.equal(prefixMerge.copyCandidateName(".env", 1), ".env - Copy");
assert.equal(
  prefixMerge.firstFreeCopyName("a.txt", (name) => name !== "a - Copy (2).txt"),
  "a - Copy (2).txt",
);

// ---- folder name validation -------------------------------------------------
assert.equal(prefixMerge.validateFolderName(""), "empty");
assert.equal(prefixMerge.validateFolderName("   "), "empty");
assert.equal(prefixMerge.validateFolderName("a/b"), "invalid");
assert.equal(prefixMerge.validateFolderName("a*b"), "invalid");
assert.equal(prefixMerge.validateFolderName("a:b", { windows: false }), null);
assert.equal(prefixMerge.validateFolderName("a:b"), "invalid");
assert.equal(prefixMerge.validateFolderName("CON"), "reserved");
assert.equal(prefixMerge.validateFolderName("nul.dat"), "reserved");
assert.equal(prefixMerge.validateFolderName("项目A"), null);

// ---- flatten helpers --------------------------------------------------------
assert.equal(flatten.clampFlattenDepth(0), 0);
assert.equal(flatten.clampFlattenDepth(undefined), 0);
assert.equal(flatten.clampFlattenDepth(-3), 0);
assert.equal(flatten.clampFlattenDepth(7), 5);
assert.equal(flatten.clampFlattenDepth(2.9), 2);
assert.equal(flatten.clampFlattenDepth("3"), 3);
assert.equal(flatten.parentPrefixedName("b", "file.txt"), "b_file.txt");
assert.equal(flatten.parentPrefixedName("", "file.txt"), "file.txt");
const keep = flatten.flattenKeepCandidates("b", "x.txt");
assert.equal(keep[0], "b_x.txt", "keep-both first tries parent_prefixed name");
assert.equal(keep[1], "b_x - Copy.txt", "then the shared Copy series");

assert.equal(flatten.isLocalOsPath("C:\\Users\\a"), true);
assert.equal(flatten.isLocalOsPath("D:/work"), true);
assert.equal(flatten.isLocalOsPath("\\\\server\\share\\x"), true);
assert.equal(flatten.isLocalOsPath("/Users/a"), true);
assert.equal(flatten.isLocalOsPath("awam://knowledge/x"), false);
assert.equal(flatten.isLocalOsPath("afm://guide"), false);
assert.equal(flatten.isLocalOsPath("relative\\path"), false);
assert.equal(flatten.isLocalOsPath(""), false);

assert.deepEqual(
  flatten.flattenScanTotals({
    folders: [],
    items: [
      { folder: "C:\\d", source: "C:\\d\\a\\x.txt", name: "x.txt", parentName: "a", depth: 1 },
    ],
    removableDirs: ["C:\\d\\a"],
  }),
  { files: 1, dirs: 1 },
);

// ---- flatten dialog state ---------------------------------------------------
{
  const scan = {
    folders: [{ folder: "C:\\d", fileCount: 1, dirCount: 1 }],
    items: [{ folder: "C:\\d", source: "C:\\d\\a\\x.txt", name: "x.txt", parentName: "a", depth: 1 }],
    removableDirs: ["C:\\d\\a"],
  };
  const promise = dialogs.openFlattenDialog({
    scan,
    prefixParent: false,
    depthLimit: 0,
    rescanning: false,
  });
  assert.equal(dialogs.flattenDialogOpen.value, true);
  dialogs.setFlattenDialogDepthLimit(9);
  assert.equal(dialogs.flattenDialogRequest.value.depthLimit, 5, "depth clamped to ceiling");
  dialogs.setFlattenDialogPrefixParent(true);
  dialogs.setFlattenDialogRescanning(true);
  assert.equal(dialogs.flattenDialogCanConfirm(), false, "cannot confirm while rescanning");
  dialogs.resolveFlattenDialog(true);
  assert.equal(dialogs.flattenDialogOpen.value, true, "blocked confirm keeps the dialog open");
  dialogs.setFlattenDialogRescanning(false);
  dialogs.resolveFlattenDialog(true);
  const result = await promise;
  assert.deepEqual(result, { confirmed: true, prefixParent: true, depthLimit: 5 });
  assert.equal(dialogs.flattenDialogOpen.value, false);

  // empty scan cannot confirm
  const emptyPromise = dialogs.openFlattenDialog({
    scan: { folders: [], items: [], removableDirs: [] },
    prefixParent: false,
    depthLimit: 0,
    rescanning: false,
  });
  dialogs.resolveFlattenDialog(true);
  assert.equal(dialogs.flattenDialogOpen.value, true);
  dialogs.resolveFlattenDialog(false);
  assert.deepEqual(await emptyPromise, { confirmed: false });
}

// ---- merge dialog state -----------------------------------------------------
{
  const promise = dialogs.openMergeDialog({
    targetDir: "C:\\work",
    stripPrefix: true,
    existingKinds: { 项目a: "dir", taken: "file" },
    groups: [
      {
        prefix: "项目A",
        folderName: "项目A",
        cancelled: false,
        existing: true,
        entries: [
          { path: "p1", name: "项目A_需求.docx", kind: "file" },
          { path: "p2", name: "项目A_设计.pptx", kind: "file" },
        ],
      },
      {
        prefix: "项目B",
        folderName: "项目B",
        cancelled: false,
        existing: false,
        entries: [
          { path: "p3", name: "项目B_报价.xlsx", kind: "file" },
          { path: "p4", name: "项目B_合同.pdf", kind: "file" },
        ],
      },
    ],
  });
  assert.equal(dialogs.mergeDialogOpen.value, true);
  assert.equal(dialogs.mergeDialogCanConfirm(), true);
  assert.equal(dialogs.mergeEntryFinalName({ name: "项目A_需求.docx" }, "项目A", true), "需求.docx");
  assert.equal(dialogs.mergeEntryFinalName({ name: "项目A_需求.docx" }, "项目A", false), "项目A_需求.docx");

  // duplicate folder names block confirm
  dialogs.setMergeDialogGroupName(1, "项目A");
  assert.equal(dialogs.mergeDialogGroupProblem(dialogs.mergeDialogRequest.value, 1), "duplicate");
  assert.equal(dialogs.mergeDialogCanConfirm(), false);
  // existing-file collision blocks confirm
  dialogs.setMergeDialogGroupName(1, "taken");
  assert.equal(dialogs.mergeDialogGroupProblem(dialogs.mergeDialogRequest.value, 1), "fileConflict");
  assert.equal(dialogs.mergeDialogCanConfirm(), false);
  // invalid name blocks confirm
  dialogs.setMergeDialogGroupName(1, "bad/name");
  assert.equal(dialogs.mergeDialogGroupProblem(dialogs.mergeDialogRequest.value, 1), "invalid");
  dialogs.resolveMergeDialog(true);
  assert.equal(dialogs.mergeDialogOpen.value, true, "invalid confirm is ignored");

  // existing folder hint follows the edited name (case-insensitive)
  dialogs.setMergeDialogGroupName(1, "项目a");
  assert.equal(dialogs.mergeDialogRequest.value.groups[1].existing, true);
  // cancel group 1 → confirm allowed with only group 0
  dialogs.setMergeDialogGroupCancelled(1, true);
  assert.equal(dialogs.mergeDialogCanConfirm(), true);
  // cancelling every group blocks confirm
  dialogs.setMergeDialogGroupCancelled(0, true);
  assert.equal(dialogs.mergeDialogCanConfirm(), false);
  dialogs.setMergeDialogGroupCancelled(0, false);
  dialogs.setMergeDialogStripPrefix(false);
  dialogs.resolveMergeDialog(true);
  const result = await promise;
  assert.equal(result.confirmed, true);
  if (result.confirmed) {
    assert.equal(result.stripPrefix, false);
    assert.equal(result.groups.length, 1, "cancelled groups are not moved");
    assert.equal(result.groups[0].folderName, "项目A");
  }

  // empty prefix detection → empty dialog cannot confirm
  const emptyPromise = dialogs.openMergeDialog({
    targetDir: "C:\\work",
    stripPrefix: true,
    existingKinds: {},
    groups: [],
  });
  assert.equal(dialogs.mergeDialogCanConfirm(), false);
  dialogs.resolveMergeDialog(true);
  assert.equal(dialogs.mergeDialogOpen.value, true);
  dialogs.resolveMergeDialog(false);
  assert.deepEqual(await emptyPromise, { confirmed: false });
}

// ---- arrange undo record ----------------------------------------------------
{
  const changes = [
    { from: "C:\\d\\a\\x.txt", to: "C:\\d\\x.txt", kind: "moved" },
    { from: "C:\\d\\b\\y.txt", to: "C:\\d\\y.txt", kind: "movedReplace" },
    { from: "C:\\d\\c\\z.txt", to: "C:\\d\\z.txt", kind: "created" },
    { from: "C:\\same", to: "C:\\same", kind: "moved" },
  ];
  const record = stack.arrangeUndoRecord(changes, ["C:\\work\\项目A"], ["C:\\d\\a"]);
  assert.equal(record.kind, "arrange");
  assert.equal(record.moves.length, 2, "only real moves enter the undo record");
  assert.deepEqual(record.createdDirs, ["C:\\work\\项目A"]);
  assert.deepEqual(record.removedDirs, ["C:\\d\\a"]);
  const dirs = stack.dirsAffectedByUndo(record);
  assert.ok(dirs.includes("C:\\d"), "parents of moved targets invalidated");
  assert.ok(dirs.includes("C:\\d\\a"), "source folders invalidated");
  assert.ok(dirs.includes("C:\\work\\项目A"), "created folder invalidated");
  // fingerprint contamination still applies to the moved-to targets
  assert.equal(
    stack.isContaminated(
      [{ size: 1, modifiedMs: 10 }],
      [{ size: 1, modifiedMs: 10 }],
    ),
    false,
  );
  assert.equal(
    stack.isContaminated(
      [{ size: 1, modifiedMs: 10 }],
      [{ size: 2, modifiedMs: 10 }],
    ),
    true,
  );
}

console.log("quick-tools checks OK (prefix groups, stripping, flatten helpers, dialogs, arrange undo).");
