// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { mock } from "node:test";
import {
  createFolderSearch,
  type FolderSearchResult,
  type FolderSearchState,
} from "../src/search/folderSearch.ts";

mock.timers.enable({ apis: ["setTimeout"] });
const requests: Array<{
  path: string;
  query: string;
  resolve: (result: FolderSearchResult) => void;
  reject: (reason: unknown) => void;
}> = [];
let query = " report ";
function pane() {
  const states: FolderSearchState[] = [];
  const schedule = createFolderSearch(
    () => query,
    (path, query) => new Promise((resolve, reject) => {
      requests.push({ path, query, resolve, reject });
    }),
    (state) => states.push(state),
  );
  return { schedule, state: () => states.at(-1) };
}
const primary = pane();
const secondary = pane();
for (const path of ["afm://guide", "AFM://RECYCLE-BIN/", "awam://root", "awam://remote/dir"]) {
  primary.schedule(path);
  assert.equal(primary.state()?.status, "unsupported");
}
mock.timers.tick(250);
assert.equal(requests.length, 0);

primary.schedule("C:\\docs");
primary.schedule("D:\\docs");
secondary.schedule("\\\\host\\share");
mock.timers.tick(250);
assert.deepEqual(requests.map(({ path, query }) => [path, query]), [
  ["D:\\docs", "report"], ["\\\\host\\share", "report"],
]);
primary.schedule("/Users/test");
requests[0].reject("old error");
requests[1].reject(new Error("access denied"));
await Promise.resolve();
assert.equal(primary.state()?.status, "loading");
assert.deepEqual(secondary.state(), { status: "failed", reason: "access denied" });

mock.timers.tick(250);
const empty: FolderSearchResult = { path: "/Users/test", query: "report", entries: [], truncated: false };
requests[2].resolve(empty);
await Promise.resolve();
assert.deepEqual(primary.state(), { status: "ready", result: empty });

primary.schedule(empty.path);
mock.timers.tick(250);
query = "";
primary.schedule("");
requests[3].reject("late error");
await Promise.resolve();
assert.equal(primary.state()?.status, "idle");

query = empty.query;
primary.schedule(empty.path);
mock.timers.tick(250);
primary.schedule(empty.path);
mock.timers.tick(250);
const truncated = { ...empty, truncated: true };
requests[5].resolve(truncated);
await Promise.resolve();
requests[4].resolve(empty);
await Promise.resolve();
assert.deepEqual(primary.state(), { status: "ready", result: truncated });

primary.schedule(empty.path);
mock.timers.tick(250);
primary.schedule("awam://root");
requests[6].resolve(empty);
await Promise.resolve();
assert.equal(primary.state()?.status, "unsupported");
mock.timers.reset();
