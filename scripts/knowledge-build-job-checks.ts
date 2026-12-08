/** 建库作业纯逻辑门禁（ADR 0040 / issue #40 S1）。 */
import assert from "node:assert/strict";
import {
  defaultWorkCopyPath,
  syncBuildJobFromIndexConfig,
  validateBuildJobForm,
} from "../src/packs/knowledge/knowledgeBuildJob.ts";

assert.equal(
  validateBuildJobForm({
    sourcePath: "",
    workCopyPath: "/w",
    sourceId: "id",
    dataRoot: "/d",
  }),
  "sourcePathRequired",
);
assert.equal(
  validateBuildJobForm({
    sourcePath: "/s",
    workCopyPath: "",
    sourceId: "id",
    dataRoot: "/d",
  }),
  "workCopyPathRequired",
);
assert.equal(
  validateBuildJobForm({
    sourcePath: "/s",
    workCopyPath: "/w",
    sourceId: "  ",
    dataRoot: "/d",
  }),
  "sourceIdRequired",
);
assert.equal(
  validateBuildJobForm({
    sourcePath: "/s",
    workCopyPath: "/w",
    sourceId: "demo",
    dataRoot: "",
  }),
  "dataRootRequired",
);
assert.equal(
  validateBuildJobForm({
    sourcePath: "/s",
    workCopyPath: "/w",
    sourceId: "demo",
    dataRoot: "/d",
  }),
  null,
);
assert.equal(
  validateBuildJobForm({
    sourcePath: "C:/data",
    workCopyPath: "C:/data/work",
    sourceId: "demo",
    dataRoot: "C:/data",
  }),
  "sourcePathSameAsDataRoot",
);
assert.equal(
  validateBuildJobForm({
    sourcePath: "C:/same",
    workCopyPath: "C:/same",
    sourceId: "demo",
    dataRoot: "C:/data",
  }),
  "sourcePathSameAsWorkCopy",
);

assert.equal(defaultWorkCopyPath("G:/Knowledge/data", "logseq-main"), "G:/Knowledge/data/logseq-main");
assert.equal(defaultWorkCopyPath("G:/Knowledge/data/", "logseq-main"), "G:/Knowledge/data/logseq-main");
assert.equal(defaultWorkCopyPath("", "logseq-main"), "");

assert.deepEqual(
  syncBuildJobFromIndexConfig(
    {
      "power.awamKnowledgeSourceId": "logseq-main",
      "power.awamKnowledgeDataRoot": "G:/Knowledge/data",
    },
    { workCopyPath: "" },
  ),
  {
    sourceId: "logseq-main",
    dataRoot: "G:/Knowledge/data",
    workCopyPath: "G:/Knowledge/data/logseq-main",
  },
);
assert.deepEqual(
  syncBuildJobFromIndexConfig(
    {
      "power.awamKnowledgeSourceId": "logseq-main",
      "power.awamKnowledgeDataRoot": "G:/Knowledge/data",
    },
    { workCopyPath: "G:/custom/work" },
  ),
  {
    sourceId: "logseq-main",
    dataRoot: "G:/Knowledge/data",
    workCopyPath: "G:/custom/work",
  },
);

console.log("knowledge-build-job-checks OK");
