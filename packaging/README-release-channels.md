# Release channel manifest

`release-channels.json` is the **single source of truth** for how A File Manager
is distributed. The software portal at `software.awam.wang` (repo
`awam-software`) reads this file via `scripts/sync-release-channels.mjs` and
regenerates the product JSON's `installMethods` and per-version
`downloadSources` blocks.

## Layout

- **`identity`** — product name, GitHub repo, license.
- **`platformNotes`** — one-liner shown near the header of the site page.
- **`channels.<name>`** — each distribution channel with a `status`:
  - `live` — install method rendered normally.
  - `pending` — install method rendered but flagged as "即将上线" with the
    `pendingNote`. Command is still shown for copy-paste on the target day.
  - `disabled` — install method / download source omitted entirely.
- **`releases[]`** — per-version asset list. The site script maps each entry
  straight into `versions[]` with `downloadSources[]`.

## Channel-specific rules

- **winget** (`Awam.AFileManager`) — `status: pending` until the PR at
  microsoft/winget-pkgs merges AND the package appears in `winget search`.
  Flip to `live` afterwards; the site will stop showing the "即将上线" tag.
  Local manifests are produced by `scripts/package-winget.mjs` per ADR 0032.
- **Homebrew** (`awamwang/homebrew-tap`) — the release workflow keeps the cask
  in sync automatically; `status: live` reflects that. Ad-hoc builds are the
  reason we self-host the tap: official `homebrew/cask` rejects unsigned
  builds from Homebrew 5 (2026-09) onward.
- **OSS** — bucket `awam-software`, prefix `releases/a-file-manager`. Kept
  `disabled` until binaries are uploaded via `pnpm release:upload` in the
  awam-software repo. Flip to `live` and add `ossObjectKey` on each download
  source to publish the self-hosted link.

## Local secrets

`scripts/release-secrets.env` (gitignored) keeps the tokens used by the
workflow. Copy `scripts/release-secrets.example.env` to it, fill in the
values, then run:

```bash
npm run secrets:sync -- --check    # local filled vs. remote configured
npm run secrets:sync -- --dry-run  # preview names only
npm run secrets:sync               # write via `gh secret set` (stdin, never echoed)
```

Requires `gh auth login` with admin access to `awamwang/a-file-manager`.
`--use-gh-token` reuses the current `gh auth token` for empty
`SCOOP_BUCKET_TOKEN` / `WINGET_PAT` slots; a dedicated Classic PAT with `repo`
scope is safer. GitHub never returns secret values, so keep the local file.

## Update flow

1. Push `vX.Y.Z` / run the Release workflow with `publish=true`. For final
   stable releases the workflow now performs these channel updates on its own:
   - `sync-release-channel-manifest` adds the version to this file (the single
     source of truth) and commits it back to `master`;
   - `publish-homebrew-tap` pushes the cask (existing);
   - `publish-scoop-bucket` renders and pushes
     `awamwang/scoop-bucket/bucket/a-file-manager.json` with the real sha256;
   - `prepare-winget-manifests` uploads ready-to-submit manifests as an
     artifact, and opens the winget-pkgs PR automatically **only when the
     `WINGET_PAT` repository secret is configured**. Without that secret the
     PR stays a human action; no download/hash work is left either way.
2. In the awam-software repo, run the release skill's two sync commands:
   `pnpm release:sync-channels -- --slug a-file-manager` and
   `pnpm release:sync-promos -- --slug a-file-manager`. The second keeps the
   promotion ledger, the "as of vX.Y.Z" landing-page copy and the pending
   winget/MacUpdate reminders in sync.
3. `pnpm test && pnpm deploy:site`.
4. Open the winget PR from the workflow artifact, and update the MacUpdate
   listing (no public API; still manual/assisted).

The sync scripts are idempotent and preserve fields they do not own.
