// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 托管模式端口权威回归门禁：实际端口（含顺延）由 managed record 决定，
 * 客户端解析必须读独立托管权威，静态 settings/环境变量不得反向覆盖。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const gateway = read("src-tauri/src/providers/gateway.rs");
for (const needle of [
  "static MANAGED_URL",
  "pub fn set_managed_gateway_url(",
  "if let Ok(guard) = MANAGED_URL.lock()",
  "托管记录（若 managed）→ 环境变量 → 设置",
]) {
  assert.ok(gateway.includes(needle), `providers/gateway.rs 缺少 ${needle}`);
}
assert.ok(
  gateway.indexOf("MANAGED_URL.lock()") < gateway.indexOf("std::env::var(\"AWAM_GATEWAY_URL\")"),
  "managed 地址必须在环境变量之前解析",
);

const knowledge = read("src-tauri/src/knowledge_service.rs");
for (const needle of [
  "static MANAGED_URL",
  "pub fn set_managed_base_url(",
  "托管记录（若 managed）→ 环境变量 → 设置",
]) {
  assert.ok(knowledge.includes(needle), `knowledge_service.rs 缺少 ${needle}`);
}

const commands = read("src-tauri/src/managed_dependency/commands.rs");
assert.ok(
  commands.includes("crate::providers::gateway::set_managed_gateway_url(managed_url)"),
  "file-gateway 客户端必须走托管权威 setter",
);
assert.ok(
  commands.includes("crate::knowledge_service::set_managed_base_url(managed_url)"),
  "knowledge 客户端必须走托管权威 setter",
);
assert.ok(
  !commands.includes("crate::providers::gateway::set_configured_gateway_url(Some(&record.base_url))"),
  "managed 端口不得写回静态配置通道",
);
assert.ok(
  /pub\(crate\) fn sync_managed_client_url[\s\S]{0,500}record\.mode == DependencyMode::Managed[\s\S]{0,300}None/.test(commands),
  "config-mode 必须清除托管权威，而不是留下旧端口",
);

// 启动恢复必须先灌入托管权威，否则 lib.rs 先加载的 settings.json 会暂时成为权威。
const startup = commands.slice(commands.indexOf("pub fn reconcile_managed_on_startup"));
assert.ok(
  startup.indexOf("sync_managed_client_url(&record);") < startup.indexOf("if record.mode != DependencyMode::Managed"),
  "启动恢复必须先把 record 灌进客户端解析，再处理 config-mode 分支",
);

// 顺延后的端口必须同时写回 record 并注入子进程，不能只改一边。
assert.ok(
  commands.includes("record.base_url ="),
  "apply_managed_port 必须把顺延端口写回 record",
);
assert.ok(
  commands.includes("contrib.env.insert(var, port.to_string())"),
  "apply_managed_port 必须把同一端口注入 sidecar 环境",
);

// 静态配置保存仍可用，但只写 CONFIGURED_URL，不接触 MANAGED_URL。
const settings = read("src-tauri/src/settings/mod.rs");
assert.ok(
  settings.includes("crate::providers::gateway::set_configured_gateway_url(gateway_url_patch.as_deref())"),
  "settings_set 保持手动配置通道",
);
assert.ok(
  !settings.includes("set_managed_gateway_url"),
  "settings_set 不得清除或覆盖托管权威",
);
