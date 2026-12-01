// SPDX-License-Identifier: GPL-3.0-or-later
// Run via: node --import scripts/register-ts-resolve.mjs --experimental-strip-types scripts/release-channels-checks.ts
//
// 发版渠道注册的纯函数基线。
//
// buildRelease 会用「上一条 stable release」当模板生成新版本。模板里不同下载源的 url
// 语义不同：github 指 Release 页，edgeone 指 dl.awam.wang 直链。早先的实现把两者统一
// 替换成 tagUrl，结果官网的「EdgeOne 全球加速」按钮会指回 GitHub 发布页，镜像源名存实亡。
// 这里钉住按源类型分别重写的行为。

import assert from "node:assert/strict";
import { retargetDownloadSource } from "../scripts/sync-release-channels.mjs";

const TAG = "https://github.com/awamwang/a-file-manager/releases/tag/v0.5.0";

// 1) edgeone 直链：保留域名与文件名，路径与文件名两处版本号都换掉
assert.deepEqual(
  retargetDownloadSource(
    {
      type: "edgeone",
      label: "EdgeOne 全球加速（Windows 主线版安装器）",
      url: "https://dl.awam.wang/awamwang/a-file-manager/releases/download/v0.4.0/A.File.Manager_0.4.0_x64-setup.exe",
    },
    "0.5.0",
    "0.4.0",
    TAG,
  ),
  {
    type: "edgeone",
    label: "EdgeOne 全球加速（Windows 主线版安装器）",
    url: "https://dl.awam.wang/awamwang/a-file-manager/releases/download/v0.5.0/A.File.Manager_0.5.0_x64-setup.exe",
  },
  "edgeone 直链被改成了非镜像地址",
);

// 2) beta → stable：模板版本带后缀时也要能替换干净
assert.equal(
  retargetDownloadSource(
    {
      type: "edgeone",
      url: "https://dl.awam.wang/awamwang/a-file-manager/releases/download/v0.5.0-beta.2/A.File.Manager_0.5.0-beta.2_x64.dmg",
    },
    "0.5.0",
    "0.5.0-beta.2",
    TAG,
  ).url,
  "https://dl.awam.wang/awamwang/a-file-manager/releases/download/v0.5.0/A.File.Manager_0.5.0_x64.dmg",
);

// 3) github 源指向新 tag
assert.deepEqual(retargetDownloadSource({ type: "github", url: "old" }, "0.5.0", "0.4.0", TAG), {
  type: "github",
  url: TAG,
});

// 4) oss 源靠 objectKey，新版本不能继承旧 key（否则官网会签出上一版的包）
assert.deepEqual(
  retargetDownloadSource(
    { type: "oss", ossObjectKey: "releases/a-file-manager/0.4.0/A.File.Manager_0.4.0_x64-setup.exe" },
    "0.5.0",
    "0.4.0",
    TAG,
  ),
  { type: "oss" },
);

// 5) 未知类型按 Release 页处理，避免留下上一版的死链
assert.deepEqual(retargetDownloadSource({ type: "custom", url: "old" }, "0.5.0", "0.4.0", TAG), {
  type: "custom",
  url: TAG,
});

console.log("release-channels checks OK (edgeone 直链保留 / 版本双处替换 / oss key 不继承)");
