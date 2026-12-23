// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Switchable macOS runner selector for the Release workflow (2026-12-23).
 *
 * Why: PyInstaller freezes a sidecar for the *host* architecture, so the
 * `macos-aarch64` feed slice cannot be produced on Intel macOS, Linux or Windows.
 * GitHub's shared arm64 macOS pool intermittently cancels queued jobs after
 * 15 min ("not acquired by Runner"), which leaves the draft Release with every
 * installer built but no `manifest.json`. Making the runner label switchable
 * (workflow_dispatch input > repo variable > default) lets the same tag be
 * rebuilt on an Apple Silicon self-hosted runner or a quieter hosted image
 * without editing the workflow or moving the tag.
 *
 * Pure logic only — no fs, no network — so check-runner-switch.mjs can test it
 * deterministically offline.
 */

export const ARM_RUNNER_ALLOWLIST = Object.freeze([
  "macos-latest",
  "macos-14",
  "macos-15",
  "macos-26",
  "afm-macos-arm64",
]);

export const INTEL_RUNNER_ALLOWLIST = Object.freeze([
  "macos-15-intel",
  "macos-26-intel",
  "afm-macos-intel",
]);

export const ARM_RUNNER_ALIASES = Object.freeze({
  "": "auto",
  auto: "auto",
  "self-hosted-arm64": "afm-macos-arm64",
});

export const INTEL_RUNNER_ALIASES = Object.freeze({
  "": "auto",
  auto: "auto",
  "self-hosted-intel": "afm-macos-intel",
});

export const RELEASE_MODES = Object.freeze(["full", "feed-only"]);

/**
 * Resolve a runner label from dispatch input, repository variable and default.
 * The allowlist is the architecture guard: an Intel label must never receive
 * arm64 PyInstaller work, and vice versa.
 *
 * @param {{ input?: string, repoVar?: string, fallback: string,
 *           allowlist: readonly string[], aliases: Record<string, string> }} opts
 * @returns {string} concrete `runs-on` label
 */
export function resolveRunner({ input, repoVar, fallback, allowlist, aliases }) {
  const raw = String(input ?? "").trim() || "auto";
  const resolved = aliases[raw] ?? raw;
  const label = resolved === "auto" ? String(repoVar ?? "").trim() || fallback : resolved;
  if (!allowlist.includes(label)) {
    throw new Error(
      `Illegal runner label "${label}" (input="${raw}"); allowed: ${allowlist.join(", ")}`,
    );
  }
  return label;
}

/** @param {string} input */
export function resolveReleaseMode(input) {
  const mode = String(input ?? "").trim() || "full";
  if (!RELEASE_MODES.includes(mode)) {
    throw new Error(`Illegal release mode "${mode}"; allowed: ${RELEASE_MODES.join(", ")}`);
  }
  return mode;
}
