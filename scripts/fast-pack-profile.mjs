// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * 本地快速打包用的 Cargo release 覆盖。
 * 正式发版仍走 Cargo.toml 的 lto/codegen-units；这里只在 --fast 时覆盖环境变量，
 * 产物继续落在 target/release，且保持 debug_assertions=false（无调试控制台）。
 */

export const FAST_PACK_CARGO_ENV = Object.freeze({
  CARGO_PROFILE_RELEASE_LTO: "false",
  CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "16",
  CARGO_PROFILE_RELEASE_INCREMENTAL: "true",
});

export function applyFastPackEnv(env = process.env) {
  return { ...env, ...FAST_PACK_CARGO_ENV };
}

export function hostBundleList(platform = process.platform) {
  if (platform === "win32") return "nsis";
  if (platform === "darwin") return "app,dmg";
  return "appimage,deb";
}

export function hasBundlesFlag(args) {
  return args.some((arg) => arg === "--bundles" || arg === "-b" || arg.startsWith("--bundles="));
}
