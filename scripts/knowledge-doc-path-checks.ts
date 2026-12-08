// SPDX-License-Identifier: GPL-3.0-or-later
/** 知识域绝对路径拼接的纯逻辑行为单测（macOS / Windows / UNC）。 */
import assert from "node:assert/strict";
import { knowledgeDocAbsPath } from "../src/components/knowledge/docPath.ts";

// macOS: POSIX root keeps "/" — the old `${root}\${rel}` produced an invalid path.
assert.equal(
  knowledgeDocAbsPath("/Users/demo/notes", "sub/note.md"),
  "/Users/demo/notes/sub/note.md",
);
assert.equal(
  knowledgeDocAbsPath("/Users/demo/notes", "sub\\note.md"),
  "/Users/demo/notes/sub/note.md",
);
assert.equal(knowledgeDocAbsPath("/", "Users/demo/note.md"), "/Users/demo/note.md");
assert.equal(
  knowledgeDocAbsPath("/Volumes/知识库", "日记/2026-12-08.md"),
  "/Volumes/知识库/日记/2026-12-08.md",
);

// Windows / UNC semantics stay unchanged.
assert.equal(
  knowledgeDocAbsPath("D:\\notes", "sub/note.md"),
  "D:\\notes\\sub\\note.md",
);
assert.equal(
  knowledgeDocAbsPath("\\\\server\\share\\notes", "sub/note.md"),
  "\\\\server\\share\\notes\\sub\\note.md",
);

// No root: search icons fall back to the normalized relative path.
assert.equal(knowledgeDocAbsPath(null, "sub\\note.md"), "sub/note.md");
assert.equal(knowledgeDocAbsPath("", "sub/note.md"), "sub/note.md");

console.log("knowledge-doc-path checks OK (POSIX / Windows / UNC / no root).");
