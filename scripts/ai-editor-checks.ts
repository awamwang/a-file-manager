// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { aiEntryId, createAiDraft, matchAiEntry } from "../src/ai/aiEditor.ts";

const editor = createAiDraft({ name: "", path: "" });
const saved = { name: "Local", path: "old" };
editor.load(saved);
assert.equal(editor.dirty.value, false);
editor.draft.value.path = "new";
assert.equal(saved.path, "old");
assert.equal(editor.dirty.value, true);
let prompts = 0;
const cancel = async () => { prompts++; return false; };
assert.equal(await editor.canLeave(cancel), false);
assert.equal(editor.draft.value.path, "new");
assert.equal(await editor.canLeave(async () => true), true);
editor.reset();
assert.deepEqual(editor.draft.value, saved);
assert.equal(await editor.canLeave(cancel), true);
assert.equal(prompts, 1);
editor.draft.value.name = "New";
editor.load({ name: "New", path: "canonical" });
assert.equal(editor.dirty.value, false);
assert.equal(editor.draft.value.path, "canonical");
editor.busy.value = true;
assert.equal(await editor.canLeave(cancel), false);
assert.equal(prompts, 1);

assert.equal(aiEntryId("  Local-A ", "Ignored"), "local-a");
assert.equal(aiEntryId("", " Foo / Bar "), "foo---bar");
assert.equal(aiEntryId("", " Foo / Bar ", true), "custom-foo-bar");
assert.equal(aiEntryId("", "中文🚀"), "---");
assert.equal(aiEntryId(" my_agent ", "Other", true), "my_agent");
assert.ok(matchAiEntry("  LOCAL ", { id: "abc", displayName: "Local" }));
assert.ok(matchAiEntry("abc", { id: "ABC", displayName: "One" }));
assert.ok(!matchAiEntry("other", { id: "ABC", displayName: "One" }));
