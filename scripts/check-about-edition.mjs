// SPDX-License-Identifier: GPL-3.0-or-later
//
// Baseline gate (ADR 0025): the edition caption (`app.captionMeta`, e.g.
// "Standard · i18n" / "标准 · 国际化") lives in Settings → About, NOT in the
// title bar. Moving it back to the titlebar (or dropping the locale key)
// must fail here, not in a screenshot review.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shell = readFileSync(join(root, "src/components/shell/AppShell.vue"), "utf8");
const about = readFileSync(join(root, "src/views/AboutView.vue"), "utf8");

// 1. Title bar no longer carries the edition caption.
assert.ok(
  !shell.includes("app.captionMeta"),
  "AppShell titlebar must not render app.captionMeta (it lives in Settings → About)",
);
assert.ok(!shell.includes("caption-meta"), "stale caption-meta styling must be removed from AppShell");

// 2. Settings → About hero shows the caption next to the app identity.
assert.ok(
  about.includes('{{ t("app.captionMeta") }}'),
  "AboutView hero must render the app.captionMeta caption",
);
assert.ok(
  about.indexOf('class="about-edition"') < about.indexOf("about-tagline"),
  "edition caption sits in the brand row above the tagline",
);

// 3. Every locale still ships the caption text itself.
const localeDir = join(root, "src/i18n/locales");
for (const file of readdirSync(localeDir).filter((f) => f.endsWith(".json"))) {
  const locale = JSON.parse(readFileSync(join(localeDir, file), "utf8"));
  assert.ok(
    typeof locale.app?.captionMeta === "string" && locale.app.captionMeta.length > 0,
    `${file} must keep a non-empty app.captionMeta string`,
  );
}

console.log("About edition caption checks OK");
