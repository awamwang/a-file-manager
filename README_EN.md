# A File Manager

English | [简体中文](./README.md)

[![license](https://img.shields.io/badge/license-GPL--3.0--or--later-blue)](./LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS-lightgrey)](#download--install)
[![version](https://img.shields.io/github/v/release/awamwang/a-file-manager)](https://github.com/awamwang/a-file-manager/releases/latest)
[![stars](https://img.shields.io/github/stars/awamwang/a-file-manager?style=social)](https://github.com/awamwang/a-file-manager/stargazers)
[![downloads](https://img.shields.io/github/downloads/awamwang/a-file-manager/total)](https://github.com/awamwang/a-file-manager/releases)

A modern desktop file manager built for AI agents, based on **Tauri 2 + Vue 3** with a native
Fluent interface. It brings together dual-pane browsing, tabs, global search, and work-scene
management via "Work Groups / Projects" — so the set of locations you use every day is one
keystroke away, and you can always jump back to the context you were working on.

Three reasons to get started:

- **Dual-pane workbench** — side-by-side panes + multiple tabs fit a whole workflow in one window;
- **Work Groups / Projects** — switch back to everything you were working on with one click; your
  work scene persists, no more hunting through folders;
- **rclone virtual drives + AI** — mount virtual file systems natively, and deploy AI skills /
  MCP servers to Cursor, Claude Code, and other clients with one click.

## Screenshots

<img src="docs/screenshots/demo.gif" alt="A File Manager demo: file browsing, work group switching, project structure and global search" width="100%">

<details>
<summary>Static screenshots (expand if the GIF fails to load)</summary>

![Explorer](docs/screenshots/explorer.png)

</details>

More views:

| Work Groups | Projects |
|---|---|
| ![Work Groups](docs/screenshots/work-groups.png) | ![Projects](docs/screenshots/projects.png) |

| AI Skills & MCP | Extensions |
|---|---|
| ![AI](docs/screenshots/ai.png) | ![Extensions](docs/screenshots/extensions.png) |

## Devlog (video)

AFM is built in public. Every working session is recorded as an episode of *Tool Devlog* on Bilibili — eight episodes so far, from Day 1 to Part 8. The commentary is in Chinese; the screen is the product.

| Episode | What that session did | Length |
|---|---|---|
| [Part 8](https://www.bilibili.com/video/BV19v1LzYEjr/) | Packaging (mainline / Mac / extensions), knowledge management, voice input | 10:01 |
| [Part 7](https://www.bilibili.com/video/BV1yGsK6REmw/) | Command palette searches files and tools; every shortcut configurable | 3:06 |
| [Day 6](https://www.bilibili.com/video/BV1BuWZ6RERW/) | All filesystem providers wired in; plugin system moves forward | 8:09 |
| [Day 5](https://www.bilibili.com/video/BV1WVW36iEf5/) | Rename and other rough edges, performance baselines, AI pack distribution | 5:26 |
| [Day 4](https://www.bilibili.com/video/BV1d4W86zEun/) | Modular refactor, splitting out the Lite build, AI provider and Skills management | 4:42 |
| [Day 3](https://www.bilibili.com/video/BV1m14E6BEQ3/) | System integration; a baseline doc built from Windows Explorer conventions | 2:00 |
| [Day 2](https://www.bilibili.com/video/BV1yT4q67Et7/) | Navigation, path bar, tabs, context menu; work groups and projects defined | 5:41 |
| [Day 1](https://www.bilibili.com/video/BV1Xf4h67ED9/) | From Q-dir and Directory Opus to building our own: why AFM exists | 7:16 |

Full series: [Tool Devlog · A File Manager on Bilibili](https://space.bilibili.com/3546575922006215/lists/5190308?type=series)

## Why AFM

> Based on public information, as of v0.4.0; corrections via PR are welcome.

| Dimension | A File Manager | Windows Explorer | Total Commander | Directory Opus |
|---|---|---|---|---|
| Dual-pane browsing | ✅ | ❌ | ✅ | ✅ |
| Multiple tabs | ✅ | Limited | ✅ | ✅ |
| Persistent Work Groups / Project scenes | ✅ Unique | ❌ | ❌ | Partial (via config) |
| Global search (Discovery) | ✅ | Basic | Plugins | ✅ |
| rclone / virtual file systems | ✅ Native mount | ❌ | Plugins | Plugins |
| Optional one-click AI / MCP deployment | ✅ | ❌ | ❌ | ❌ |
| Native Fluent UI + light/dark themes | ✅ | ✅ | Traditional UI | Customizable |
| Multilingual (EN / ZH / JA / DE / FR) | ✅ | System language | Language packs | Language packs |
| License / price | GPL-3.0, free & open source | Bundled with OS | Shareware | Commercial |

## Key Features

- **Browsing & operations**: list / icon views, dual panes, multiple tabs, breadcrumbs and sidebar
  (drives, frequent locations, favorites); copy / cut / paste, drag & drop, rename, delete to
  recycle bin with restore, undo support (Ctrl+Z).
- **Work Groups**: save a set of frequently used folders as a "scene"; switching a work group
  restores the matching tabs. Ideal for switching between clients or tasks.
- **Projects**: created from a work group, materialized as real directories on disk containing
  shared documents, workspace member links, and AI skill / MCP configs — everything you need to
  keep working around one project.
- **Global search (Discovery)**: find files and apps across multiple locations.
- **Virtual sources & extensions**: plug in rclone, the awam-file gateway, and other virtual file
  systems; inject optional tool runtimes via Feature Packs.
- **Optional AI capabilities**: AI skills and MCP ship as optional add-ons (a Lite build without
  them is also available).
- **Look & feel / localization**: Fluent design language, dark / light themes; built-in
  English, Chinese (Simplified/Traditional), Japanese, German, and French.

> Windows and macOS are built continuously (see Download). AI skills and MCP are optional add-ons.

## Download & Install

**macOS one-liner (recommended):**

```sh
brew install --cask awamwang/tap/a-file-manager
# Upgrade: brew upgrade --cask a-file-manager
```

A self-hosted tap is not subject to the official homebrew/cask restrictions on unsigned packages;
the quarantine flag is cleared automatically, and on macOS 15+ the app opens with a double-click.

**Windows (winget, under review):**

```sh
winget install --id Awam.AFileManager -e
```

> The winget manifest PR is still pending Microsoft review, so the command is not usable yet. It
> will go live once approved; until then, please grab the installer from the Releases below.

Every GitHub Release (published from `v*` tags) ships installers:

| What you want | Download |
|---|---|
| **Latest release (recommended)** | [releases/latest](https://github.com/awamwang/a-file-manager/releases/latest) |
| **All versions / changelog** | [Releases](https://github.com/awamwang/a-file-manager/releases) |

Download the `*-setup.exe` from the Release page and run it. Each version typically comes in:

- **Mainline** (default, includes AI skills — the regular stable build, recommended);
- **Lite** (no AI add-ons, `-lite` suffix, optional);
- **Feature Packs** (extra capabilities such as virtual file systems, take as needed).

macOS users can also download the matching `.dmg` / `.app.zip` (Apple Silicon / Intel), or use the
`macos-install.sh` one-line installer script from the Release. See the FAQ at the end for signing
notes. If your machine does not have the WebView2 runtime yet, the installer provisions it
automatically — no manual steps needed.

## Requirements

- **OS**: Windows 10 / 11 · macOS (see Releases).
- **WebView2 Runtime**: required to run; the installer handles it, and you can check it under
  "Settings → Health".
- **Optional dependencies**: rclone, the awam-file gateway, QuickLook / PowerToys Peek, local
  IDEs, and more as needed. "Settings → Health" tells you what is missing and how to get it.

## License

[GPL-3.0-or-later](./LICENSE). No restrictions for personal / private use; redistribution or
commercial use must comply with the GPL (including providing the corresponding source code).

## Development / Local Run / Contributing

- Local run, build, test gates, and the release process: [docs/development.md](./docs/development.md)
- Contribution guide and PR conventions: [CONTRIBUTING.md](./CONTRIBUTING.md)
- Architecture and feature map: [docs/a-file-manager-feature-map.md](./docs/a-file-manager-feature-map.md)

## FAQ

**Q: macOS says "cannot be opened because it is from an unidentified developer"?**

The current macOS build is ad-hoc signed (no Developer ID / notarization). Installing with the
Homebrew command above clears the quarantine attribute automatically, and the app opens with a
double-click afterwards. If you downloaded the `.dmg` manually, follow the "Open Help.txt"
included in the package.

## Support the Project

A File Manager is maintained by an independent developer and iterates rapidly (0.2 → 0.4). If it
saves you time:

- Give it a [Star](https://github.com/awamwang/a-file-manager/stargazers) or Watch the repository
  on GitHub — that is the biggest motivation;
- For problems or feature ideas, feel free to [open an Issue](https://github.com/awamwang/a-file-manager/issues)
  or submit a PR — see [CONTRIBUTING.md](./CONTRIBUTING.md).
