// SPDX-License-Identifier: GPL-3.0-or-later
// 应用自更新（ADR 0035）门禁：清单纯函数行为 + 关键事实的静态针。
// 清单形状错了不会报错，只会让某些用户静默收不到升级——所以形状必须有基线。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isGateWired } from "./gate-wiring.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

// ── 1. 清单纯函数基线（真执行） ─────────────────────────────────
const registerUrl = pathToFileURL(join(root, "scripts/register-ts-resolve.mjs")).href;
for (const name of ["update-manifest-checks.ts", "update-recommend-checks.ts"]) {
  const runner = join(root, "scripts", name);
  const result = spawnSync(
    process.execPath,
    ["--import", registerUrl, "--experimental-strip-types", runner],
    { cwd: root, encoding: "utf8" },
  );
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// ── 2. 信任锚在位 ──────────────────────────────────────────────
// 公钥是客户端唯一的信任来源；它丢了或被换掉，签名体系等于没有。
const pubKeyPath = join(root, "packaging", "update-minisign.pub");
if (!existsSync(pubKeyPath)) fail("缺少 packaging/update-minisign.pub（自更新信任锚）");
const pubKey = readFileSync(pubKeyPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
if (pubKey.length !== 2) fail("update-minisign.pub 应为两行（untrusted comment + base64 公钥）");
if (!/^untrusted comment: minisign public key [0-9A-F]{16}$/.test(pubKey[0])) {
  fail("update-minisign.pub 首行不是 minisign 公钥注释");
}
if (!/^RW[A-Za-z0-9+/]+=*$/.test(pubKey[1])) fail("update-minisign.pub 次行不是 minisign base64 公钥");

// ── 3. 清单生成脚本的对外契约 ─────────────────────────────────
const gen = readFileSync(join(root, "scripts", "gen-update-manifest.mjs"), "utf8");
for (const needle of [
  "export function buildUpdateManifest",
  "export function assertAutoInstallTargets",
  "export function expectedTargets",
  "export function ossObjectKey",
  "export const AUTO_INSTALL_TARGETS",
]) {
  if (!gen.includes(needle)) fail(`gen-update-manifest.mjs 缺少 ${needle}`);
}
// 官方 url 字段必须指向免费源，不能默认指向自家 API（成本与可用性都写在 ADR 0035 §3）
if (!gen.includes('url: sources[0].url')) fail("清单的官方 url 字段应取首个源（GitHub）");
// OSS 桶是私有的，清单里不得出现裸对象地址
if (gen.includes("oss-public") || /sources[\s\S]{0,200}ossObjectUrl/.test(gen)) {
  fail("清单里出现了裸 OSS 对象地址，必须走 api 签名路由");
}

// ── 4. npm 脚本已接线（孤儿门禁等于没门禁） ────────────────────
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (!pkg.scripts["gen:update-manifest"]) fail("package.json 缺少 gen:update-manifest");
if (!pkg.scripts["publish:oss"]) fail("package.json 缺少 publish:oss");
if (!pkg.scripts["test:app-update"]) fail("package.json 缺少 test:app-update");
if (!isGateWired(pkg, "test:app-update")) {
  fail("test:app-update 未接入 npm test（聚合链或并发 runner 均未覆盖）");
}

// ── 5. 发版流水线真的会产出并上传清单 ─────────────────────────
// 脚本写得再好，流水线不调它，用户永远收不到升级。
const workflow = readFileSync(join(root, ".github", "workflows", "release.yml"), "utf8");
for (const needle of [
  "publish-oss-mirror",
  "scripts/gen-update-manifest.mjs",
  "scripts/publish-oss-release.mjs",
  "secrets.AFM_UPDATE_MINISIGN_KEY",
  "secrets.OSS_ACCESS_KEY_ID",
  "latest.json",
]) {
  if (!workflow.includes(needle)) fail(`release.yml 缺少 ${needle}`);
}
// 清单必须在 finalize 之前产出：finalize 会把 draft 转正式，先转正式再补清单等于发布了一个不能升级的版本
const manifestJobAt = workflow.indexOf("publish-oss-mirror:");
const finalizeAt = workflow.indexOf("\n  finalize:");
if (manifestJobAt < 0 || finalizeAt < 0) fail("release.yml 缺少 publish-oss-mirror 或 finalize job");
if (manifestJobAt > finalizeAt) fail("publish-oss-mirror 必须在 finalize 之前定义（finalize 需要它作为前置）");
if (!/needs:\s*\[[^\]]*publish-oss-mirror/.test(workflow.slice(finalizeAt))) {
  fail("finalize 的 needs 必须包含 publish-oss-mirror");
}

// ── 6. 客户端接线：命令名、信任锚、验签顺序、设置与文案 ────────────
// 这一段防的是「服务端全对、客户端根本没接」——那和没做出来是一样的。
const lib = readFileSync(join(root, "src-tauri", "src", "lib.rs"), "utf8");
if (!/^mod app_update;$/m.test(lib)) fail("lib.rs 未声明 mod app_update");
for (const cmd of ["app_update_status", "app_update_check", "app_update_install"]) {
  if (!lib.includes(`app_update::${cmd}`)) fail(`lib.rs 的 invoke_handler 缺少 ${cmd}`);
}

const rust = readFileSync(join(root, "src-tauri", "src", "app_update", "mod.rs"), "utf8");
for (const cmd of ["app_update_status", "app_update_check", "app_update_install"]) {
  if (!rust.includes(`pub fn ${cmd}`) && !rust.includes(`pub async fn ${cmd}`)) {
    fail(`app_update/mod.rs 缺少命令 ${cmd}`);
  }
}
// 公钥必须编译进二进制，不能运行时从磁盘/网络取——否则信任锚可被替换
if (!rust.includes('include_str!("../../../packaging/update-minisign.pub")')) {
  fail("app_update 未把 update-minisign.pub 编译进二进制");
}
// 验签必须在解析**之前**：先 parse 再用清单内容，等于已经信了不可信输入
const firstVerify = rust.indexOf("verify_minisign(");
const firstParse = rust.indexOf("parse_manifest(&body)");
if (firstVerify < 0 || firstParse < 0) fail("app_update 缺少 verify_minisign / parse_manifest(&body)");
if (firstVerify > firstParse) fail("清单必须先验签再解析（verify_minisign 应出现在 parse_manifest 之前）");
if ((rust.match(/verify_minisign\(body\.as_bytes\(\)/g) || []).length < 2) {
  fail("检查与安装两条路径都必须验签（各有一次 verify_minisign）");
}
// 静默安装参数漏了 /R，用户的桌面就空了（模板里只有 silent 模式才认这个开关）
if (!rust.includes('["/S", "/R"]')) fail("安装参数必须是 /S /R（静默 + 装完拉起）");

const feState = readFileSync(join(root, "src", "state", "appUpdate.ts"), "utf8");
for (const cmd of ["app_update_status", "app_update_check", "app_update_install"]) {
  if (!feState.includes(`"${cmd}"`)) fail(`appUpdate.ts 未调用 ${cmd}`);
}
if (!feState.includes("export function startUpdateAutoCheck")) {
  fail("appUpdate.ts 缺少 startUpdateAutoCheck（自动检查调度）");
}
const shell = readFileSync(join(root, "src", "components", "shell", "AppShell.vue"), "utf8");
if (!shell.includes("startUpdateAutoCheck()")) fail("AppShell 未启动自动检查调度");

// 设置在位：默认开。少了这条，用户没处关掉自动检查。
const defaults = readFileSync(join(root, "src-tauri", "src", "settings", "defaults.rs"), "utf8");
if (!defaults.includes('"update.autoCheck"')) fail("settings/defaults.rs 缺少 update.autoCheck");
if (!/def\(\s*"update\.autoCheck"[\s\S]{0,400}?json!\(true\)/.test(defaults)) {
  fail("update.autoCheck 必须默认 true");
}

// 文案六语齐备：漏一个语言，那个语言的用户就只看到 key 名
const locales = ["en", "zh-CN", "zh-TW", "ja", "de", "fr"];
const requiredKeys = [
  "title", "current", "check", "checking", "available", "upToDate", "failed", "notes",
  "install", "installing", "sourceGithub", "sourceOss", "autoCheck", "autoCheckHint",
  "macosNotice", "downloadPage", "confirmTitle", "confirmIntro", "confirmApp",
  "sidecarName", "confirmFootNote", "confirmOk", "badge",
  "recommendTitle", "recommendVersion", "recommendDefault", "recommendUpgrade", "recommendDismiss",
];
for (const loc of locales) {
  const doc = JSON.parse(readFileSync(join(root, "src", "i18n", "locales", `${loc}.json`), "utf8"));
  const block = doc.update;
  if (!block) fail(`${loc}.json 缺少 update 命名空间`);
  for (const key of requiredKeys) {
    if (typeof block[key] !== "string" || !block[key].trim()) fail(`${loc}.json 缺少 update.${key}`);
  }
}

// 托盘的非模态入口（ADR 0035 §6）：发现新版不能只靠用户自己去关于页翻。
// Rust 的菜单项、Rust 发的事件名、前端监听的事件名三处必须对得上，否则点了没反应。
const tray = readFileSync(join(root, "src-tauri", "src", "system_tray.rs"), "utf8");
if (!tray.includes('const UPDATE_MENU_ID: &str = "check_update"')) {
  fail("system_tray.rs 缺少托盘更新项（UPDATE_MENU_ID）");
}
if (!tray.includes("pub fn set_update_menu_state")) {
  fail("system_tray.rs 缺少 set_update_menu_state（托盘项无法反映「有新版」）");
}
if (!rust.includes("crate::system_tray::set_update_menu_state(")) {
  fail("app_update 检查成功后必须把结果写到托盘项上");
}
if (!tray.includes("crate::app_update::UPDATE_TRAY_CHECK_EVENT")) {
  fail("托盘更新项被点击后必须向前端发事件（否则点了没反应）");
}
if (!rust.includes('UPDATE_TRAY_CHECK_EVENT: &str = "app-update:tray-check"')) {
  fail("app_update 缺少 UPDATE_TRAY_CHECK_EVENT 常量");
}
if (!feState.includes('UPDATE_TRAY_CHECK_EVENT = "app-update:tray-check"')) {
  fail("appUpdate.ts 的 UPDATE_TRAY_CHECK_EVENT 必须与 Rust 侧字面一致");
}
if (!shell.includes("UPDATE_TRAY_CHECK_EVENT")) {
  fail("AppShell 未监听托盘检查事件");
}

// 设置的三个面：Rust 定义、i18n 覆盖、设置页归类。少一处就是「schema 有、用户看不见」。
const settingsFields = readFileSync(join(root, "src", "i18n", "settingsFields.ts"), "utf8");
if (!settingsFields.includes('"update.autoCheck"')) {
  fail("settingsFields.ts 的 SCHEMA_SETTING_KEYS 缺少 update.autoCheck（i18n 覆盖不到）");
}
const settingsUi = readFileSync(join(root, "src", "state", "settingsUi.ts"), "utf8");
if (!settingsUi.includes('"update.autoCheck"')) {
  fail("settingsUi.ts 未处理 update.autoCheck（会掉进 other 分组，与关于页开关重复）");
}

// ── 7. 设置侧边栏「关于」导航项的新版红点 ─────────────────────────
// 非模态提醒从关于页延伸到导航项：切到别的设置分区后也不能完全失去「有新版」的信号。
const settingsView = readFileSync(join(root, "src", "views", "SettingsView.vue"), "utf8");
if (!settingsView.includes('import { updateAvailable } from "../state/appUpdate.ts"')) {
  fail("SettingsView 未订阅 updateAvailable（导航红点不会随检查结果变化）");
}
if (/updateAvailable\s*=\s*computed/.test(settingsView)) {
  fail("SettingsView 不得自制 updateAvailable（判定必须唯一来自 appUpdate.ts）");
}
if (!/v-if="section\.id === 'about' && updateAvailable"/.test(settingsView)) {
  fail("设置侧边栏缺少仅针对 about 项、由 updateAvailable 驱动的红点");
}
if (!settingsView.includes('class="tier-update-dot"')) {
  fail("设置侧边栏缺少 tier-update-dot 红点元素");
}
if (!settingsView.includes(':aria-label="t(\'update.badge\')"')) {
  fail("导航红点缺少无障碍标签（update.badge）");
}
if (!/\.tier-update-dot\s*\{[^}]*--fluent-color-status-danger/s.test(settingsView)) {
  fail("tier-update-dot 必须使用 --fluent-color-status-danger 令牌");
}

// ── 8. 推荐升级（发布级标记 → 右下角主动弹框 → 同版本取消后不重弹） ──
if (!rust.includes('rename = "recommendedNotes"') || !rust.includes("pub recommended: bool")) {
  fail("app_update/mod.rs 缺少 recommended / recommendedNotes 清单字段");
}
if (!rust.includes("recommended: available && manifest.recommended")) {
  fail("app_update 只在确有新版时透出推荐标记（避免已最新版误弹框）");
}
if (!feState.includes("recommendedNotes: string;") || !feState.includes("recommended: boolean;")) {
  fail("appUpdate.ts 的 UpdateCheckResult 缺少推荐升级字段");
}
const recommendState = readFileSync(join(root, "src", "state", "updateRecommend.ts"), "utf8");
for (const needle of [
  "export function shouldShowRecommend",
  "export function resolveRecommendNotes",
  "export function readDismissedVersion",
  "export function writeDismissedVersion",
]) {
  if (!recommendState.includes(needle)) fail(`updateRecommend.ts 缺少 ${needle}`);
}
const recommendCard = readFileSync(
  join(root, "src", "components", "shell", "UpdateRecommendCard.vue"),
  "utf8",
);
for (const needle of [
  "shouldShowRecommend(updateResult.value, dismissedVersion.value)",
  't("update.recommendDefault"',
  "writeDismissedVersion(version)",
  "t(\"update.recommendDismiss\")",
]) {
  if (!recommendCard.includes(needle)) fail(`UpdateRecommendCard.vue 缺少 ${needle}`);
}
if (!shell.includes("<UpdateRecommendCard />")) {
  fail("AppShell 未挂载 UpdateRecommendCard（推荐升级弹框不会显示）");
}
const genManifest = readFileSync(join(root, "scripts", "gen-update-manifest.mjs"), "utf8");
for (const needle of ['"--recommended"', '"--recommended-notes"']) {
  if (!genManifest.includes(needle)) fail(`gen-update-manifest.mjs 缺少 ${needle}`);
}

console.log("check-app-update: ok");
