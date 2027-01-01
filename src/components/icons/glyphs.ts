// SPDX-License-Identifier: GPL-3.0-or-later
/** Curated Fluent metaphor catalog: Segoe codepoint + SVG fallback paths (16×16). */

export type FluentGlyphId =
  | "back"
  | "forward"
  | "up"
  | "view"
  | "commands"
  | "minimize"
  | "maximize"
  | "restore"
  | "close"
  | "folder"
  | "folderOpen"
  | "search"
  | "cloud"
  | "viewAll"
  | "board"
  | "puzzle"
  | "settings"
  | "heart"
  | "heartPulse"
  | "document"
  | "globe"
  | "color"
  | "theme"
  | "density"
  | "list"
  | "eye"
  | "eyeOff"
  | "shield"
  | "flash"
  | "bug"
  | "home"
  | "star"
  | "pin"
  | "dualPane"
  | "add"
  | "check"
  | "chevronDown"
  | "chevronRight"
  | "arrowUp"
  | "arrowDown"
  | "sort"
  | "group"
  | "arrowSwap"
  | "drill"
  | "copy"
  | "cut"
  | "paste"
  | "rename"
  | "link"
  | "copyPath"
  | "refresh"
  | "hardDrive"
  | "usbDrive"
  | "opticalDrive"
  | "eject"
  | "recycle"
  | "desktop"
  | "download"
  | "picture"
  | "musicNote"
  | "video"
  | "library"
  | "shortcut"
  | "bookmark"
  | "provider"
  | "lock"
  | "mic"
  | "help"
  | "filter"
  | "tune"
  | "save"
  | "bookOpen"
  | "terminal"
  | "code";

export type FluentGlyph = {
  /** Segoe Fluent Icons / MDL2 private-use codepoint */
  codepoint: string;
  /** SVG path `d` attributes for 16×16 viewBox */
  paths: string[];
  /**
   * Custom metaphor without a matching Segoe glyph: always render the SVG.
   * Windows prefers the font, so reusing a real codepoint here would show the
   * WRONG shape (or a tofu box for an invented PUA codepoint).
   */
  svgOnly?: boolean;
  /**
   * Optional per-path fill color (any CSS color value, e.g. a token var).
   * When omitted every path uses `currentColor`. Used by two-tone glyphs such
   * as the group ↑↓ arrow (muted up + accent down).
   */
  fills?: string[];
};

export const FLUENT_GLYPHS: Record<FluentGlyphId, FluentGlyph> = {
  back: {
    codepoint: "\uE72B",
    paths: ["M10.5 3.2 4.7 8l5.8 4.8V10h4V6h-4V3.2z"],
  },
  forward: {
    codepoint: "\uE72A",
    paths: ["M5.5 3.2 11.3 8 5.5 12.8V10h-4V6h4V3.2z"],
  },
  up: {
    codepoint: "\uE74A",
    paths: ["M8 3.5 3.2 8.3h3.3v4.2h2.8V8.3h3.3L8 3.5z"],
  },
  view: {
    codepoint: "\uE890",
    paths: [
      "M2 4.5h5v3H2v-3zm7 0h5v3H9v-3zM2 9h5v3H2V9zm7 0h5v3H9V9z",
    ],
  },
  commands: {
    codepoint: "\uE756",
    paths: [
      "M3 3.5h10v9H3v-9zm1.2 1.5v1.2h2.2L4.2 9.2l.9.9 2.8-3.7H9.5V5H4.2z",
    ],
  },
  minimize: {
    codepoint: "\uE921",
    paths: ["M3.5 7.25h9v1.5h-9v-1.5z"],
  },
  maximize: {
    codepoint: "\uE922",
    paths: ["M3.5 3.5h9v9h-9v-9zm1.25 1.25v6.5h6.5v-6.5h-6.5z"],
  },
  restore: {
    codepoint: "\uE923",
    paths: [
      "M5.5 3.5h7v7h-1.25V4.75H5.5V3.5zM3.5 5.5h7v7h-7v-7zm1.25 1.25v4.5h4.5v-4.5h-4.5z",
    ],
  },
  close: {
    codepoint: "\uE8BB",
    paths: [
      "M4.1 3.9 3.4 4.6 7.05 8.25 3.4 11.9l.7.7 3.65-3.65 3.65 3.65.7-.7-3.65-3.65L12.1 4.6l-.7-.7-3.65 3.65L4.1 3.9z",
    ],
  },
  folder: {
    codepoint: "\uE8B7",
    paths: [
      "M2.5 4.5h4l1.2 1.2H13.5v7.3H2.5V4.5zm1.2 2.4v5h8.6v-5H3.7z",
    ],
  },
  folderOpen: {
    codepoint: "\uE838",
    paths: [
      "M2 4.2h4.2l1 1.1H11v1.2H4.4L2.7 12.3h10.6l1.2-5.2H5.2L2 4.2z",
    ],
  },
  search: {
    codepoint: "\uE721",
    paths: [
      "M7 2.8a4.2 4.2 0 1 0 2.5 7.5l2.6 2.6.9-.9-2.6-2.6A4.2 4.2 0 0 0 7 2.8zm0 1.3a2.9 2.9 0 1 1 0 5.8 2.9 2.9 0 0 1 0-5.8z",
    ],
  },
  cloud: {
    codepoint: "\uE753",
    paths: [
      "M5.2 6.2a2.8 2.8 0 0 1 5.4-.8A2.6 2.6 0 0 1 12.5 10H4.2a2.3 2.3 0 0 1 1-3.8z",
    ],
  },
  viewAll: {
    codepoint: "\uE8A9",
    paths: [
      "M2.5 3.5h4v4h-4v-4zm7 0h4v4h-4v-4zm-7 7h4v4h-4v-4zm7 0h4v4h-4v-4z",
    ],
  },
  board: {
    codepoint: "\uE8FD",
    paths: [
      "M2.5 3h11v10h-11V3zm1.3 1.3v7.4h3.2V4.3H3.8zm4.5 0v4.5h4.2V4.3H8.3zm0 5.8v1.6h4.2v-1.6H8.3z",
    ],
  },
  puzzle: {
    codepoint: "\uEA86",
    paths: [
      "M6.2 2.8v1.6H4.5a1.5 1.5 0 0 0 0 3h1.7v1.2H4.5a1.5 1.5 0 0 0 0 3h1.7v1.6h1.5V11.6h1.2a1.5 1.5 0 0 0 0-3H7.7V7.4h1.2a1.5 1.5 0 0 0 0-3H7.7V2.8H6.2z",
    ],
  },
  settings: {
    codepoint: "\uE713",
    paths: [
      "M8 5.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6zm0 1.3a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM7.2 2.4h1.6l.3 1.5.9.4 1.3-.8 1.1 1.1-.8 1.3.4.9 1.5.3v1.6l-1.5.3-.4.9.8 1.3-1.1 1.1-1.3-.8-.9.4-.3 1.5H7.2l-.3-1.5-.9-.4-1.3.8-1.1-1.1.8-1.3-.4-.9L2.5 8.8V7.2l1.5-.3.4-.9-.8-1.3 1.1-1.1 1.3.8.9-.4.3-1.5z",
    ],
  },
  heart: {
    codepoint: "\uEB52",
    paths: [
      "M8 13.2 3.4 8.4A3.2 3.2 0 0 1 8 3.9a3.2 3.2 0 0 1 4.6 4.5L8 13.2z",
    ],
  },
  /** Segoe HeartPulse — health / ECG metaphor (not favorites). */
  heartPulse: {
    codepoint: "\uE95E",
    paths: [
      "M1.8 8.2h2.1l1.1-3.2 1.6 6.4 1.4-4.8.9 1.6H14.2v1.3H8.6l-.7-1.2-1.5 5.1-1.8-7.2-.5 1.5H1.8V8.2z",
    ],
  },
  document: {
    codepoint: "\uE8A5",
    paths: [
      "M4 2.5h5.2L12 5.3V13.5H4V2.5zm1.2 1.2v8.6h5.6V6.2H8.2V3.7H5.2z",
    ],
  },
  globe: {
    codepoint: "\uE774",
    paths: [
      "M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zm0 1.2c.6 0 1.5 1.7 1.7 4.3H6.3C6.5 5.4 7.4 3.7 8 3.7zm-2.9.9c-.5.7-.9 1.9-1 3.4h2C6.2 5.8 6.6 4.7 7.1 4.6zm5.8 0c.5.1.9 1.2 1.1 2.9h-2c-.1-1.5-.5-2.7-1-3.4.3.1.6.3.9.5zM4.1 9.2c.1 1.5.5 2.7 1 3.4-.3-.1-.6-.3-.9-.5-.5-.7-.9-1.9-1.1-3.4h1zm2.2 0h3.4c-.2 2.6-1.1 4.3-1.7 4.3s-1.5-1.7-1.7-4.3zm4.5 0h2c-.2 1.5-.6 2.7-1.1 3.4-.3.2-.6.4-.9.5.5-.7.9-1.9 1-3.9z",
    ],
  },
  color: {
    codepoint: "\uE790",
    paths: [
      "M8 2.5a5.5 5.5 0 0 0 0 11c1.2 0 1.8-.7 1.8-1.6 0-.4-.2-.8-.5-1.1-.3-.3-.5-.7-.5-1.1 0-.9.7-1.6 1.6-1.6H11a3.5 3.5 0 0 0 0-7H8zm-2.2 2a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2zm2.4 0a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2zm2.4 0a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2zM5.2 8a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2z",
    ],
  },
  /**
   * Theme switch — contrast ring (half-filled disc). No Segoe glyph carries this
   * metaphor, and reusing the palette (`color`) would read as "accent color".
   */
  theme: {
    codepoint: "\uE793",
    svgOnly: true,
    paths: [
      "M8 1.6a6.4 6.4 0 1 1 0 12.8 6.4 6.4 0 0 1 0-12.8zM8 2.6a5.4 5.4 0 1 0 0 10.8 5.4 5.4 0 0 0 0-10.8z",
      "M8 2.6a5.4 5.4 0 0 1 0 10.8z",
    ],
  },
  density: {
    codepoint: "\uE8FD",
    paths: [
      "M2.5 3.5h11v1.4H2.5V3.5zm0 3.8h11v1.4H2.5V7.3zm0 3.8h11v1.4H2.5v-1.4z",
    ],
  },
  /** Segoe List — layout / view-mode trigger (distinct from eye visibility). */
  list: {
    codepoint: "\uEA37",
    paths: [
      "M2.5 3.4h2.2v2.2H2.5V3.4zm3.4 0.5h7.6v1.2H5.9V3.9zM2.5 6.9h2.2v2.2H2.5V6.9zm3.4 0.5h7.6v1.2H5.9V7.4zM2.5 10.4h2.2v2.2H2.5v-2.2zm3.4 0.5h7.6v1.2H5.9v-1.2z",
    ],
  },
  eye: {
    codepoint: "\uE7B3",
    paths: [
      "M8 3.5C4.2 3.5 1.5 8 1.5 8s2.7 4.5 6.5 4.5S14.5 8 14.5 8 11.8 3.5 8 3.5zM8 5.2A2.8 2.8 0 1 1 8 10.8 2.8 2.8 0 0 1 8 5.2zm0 1.3a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z",
    ],
  },
  /**
   * Eye with a strike-through slash when hidden items are not shown.
   *
   * Segoe Fluent Icons U+E894 ("Hide" in MDL2) renders as a plain X/cross, not an
   * eye — so this glyph is `svgOnly` and always paints the eye-off SVG.
   */
  eyeOff: {
    codepoint: "\uE894",
    svgOnly: true,
    paths: [
      "M 8 4.67 c 1.84 0 3.33 1.49 3.33 3.33 0 0.43 -0.09 0.84 -0.24 1.22 l 1.95 1.95 c 1.01 -0.84 1.8 -1.93 2.29 -3.17 -1.15 -2.93 -4 -5 -7.33 -5 -0.93 0 -1.83 0.17 -2.65 0.47 l 1.44 1.44 C 7.16 4.75 7.57 4.67 8 4.67 z M 1.33 2.85 l 1.52 1.52 0.31 0.31 C 2.05 5.53 1.19 6.68 0.67 8 c 1.15 2.93 4 5 7.33 5 1.03 0 2.02 -0.2 2.92 -0.56 l 0.28 0.28 L 13.15 14.67 14 13.82 2.18 2 1.33 2.85 z M 5.02 6.53 l 1.03 1.03 c -0.03 0.14 -0.05 0.29 -0.05 0.43 0 1.11 0.89 2 2 2 0.15 0 0.29 -0.02 0.43 -0.05 l 1.03 1.03 c -0.45 0.22 -0.94 0.35 -1.47 0.35 -1.84 0 -3.33 -1.49 -3.33 -3.33 0 -0.53 0.13 -1.02 0.35 -1.47 z m 2.87 -0.52 l 2.1 2.1 0.01 -0.11 c 0 -1.11 -0.89 -2 -2 -2 l -0.11 0.01 z",
    ],
  },
  shield: {
    codepoint: "\uEA18",
    paths: [
      "M8 2.4 3.2 4.2v3.6c0 3.2 2.1 5.4 4.8 6.3 2.7-.9 4.8-3.1 4.8-6.3V4.2L8 2.4zm0 1.4 3.5 1.3v2.7c0 2.2-1.3 3.8-3.5 4.6-2.2-.8-3.5-2.4-3.5-4.6V5.1L8 3.8z",
    ],
  },
  flash: {
    codepoint: "\uE945",
    paths: ["M9.2 2.5 4.5 9.2h3.1L6.8 13.5 12.2 6.5H9.1L9.2 2.5z"],
  },
  bug: {
    codepoint: "\uEBE8",
    paths: [
      "M7.2 2.8h1.6v1.2h.8a2.2 2.2 0 0 1 2.2 2.2v.6h1.4v1.3h-1.4v1.2h1.4v1.3h-1.4v.6A2.2 2.2 0 0 1 9.6 14H6.4a2.2 2.2 0 0 1-2.2-2.2v-.6H2.8V10h1.4V8.8H2.8V7.5h1.4v-.6A2.2 2.2 0 0 1 6.4 4h.8V2.8zm.2 2.5h1.2A.9.9 0 0 1 9.5 6.2v5.6a.9.9 0 0 1-.9.9H6.6a.9.9 0 0 1-.9-.9V6.2a.9.9 0 0 1 .9-.9h.9z",
    ],
  },
  home: {
    codepoint: "\uE80F",
    paths: ["M8 2.8 2.5 7.5V13h4.2V9.5h2.6V13h4.2V7.5L8 2.8z"],
  },
  star: {
    codepoint: "\uE734",
    paths: [
      "M8 2.4 9.7 6l3.9.6-2.8 2.8.7 3.9L8 11.4l-3.5 1.9.7-3.9L2.4 6.6 6.3 6 8 2.4zm0 2.4L7 7.1l-2.3.3 1.7 1.6-.4 2.3L8 10.1l2 1.2-.4-2.3 1.7-1.6-2.3-.3L8 4.8z",
    ],
  },
  /** Segoe Pin — pushpin for pinned Navigator tabs. */
  pin: {
    codepoint: "\uE718",
    paths: [
      "M9.6 2.4 13.6 6.4l-1.1 1.1-1.4-.3-.9.9 1.6 1.6-.9.9-1.6-1.6-.9.9.3 1.4-1.1 1.1-4-4 1.1-1.1 1.4.3.9-.9L5.4 6l.9-.9 1.6 1.6.9-.9-.3-1.4 1.1-1.1zm-5.3 7.1 1.8 1.8-3.4 2.5 1.6-4.3z",
    ],
  },
  /**
   * Window frame + dashed vertical split (Dual Pane).
   * Must not share viewAll's Segoe codepoint (\uE8A9) — Windows prefers Segoe.
   */
  dualPane: {
    codepoint: "\uE8A0",
    // AFM-specific dashed-split metaphor; the Segoe codepoint renders the wrong
    // shape on Windows. Always use the same SVG as the navigator dual-pane button
    // so the context-menu row and the toolbar glyph are visually identical.
    svgOnly: true,
    paths: [
      "M2 2.8h12v10.4H2V2.8zm1.15 1.15v8.1h9.7v-8.1H3.15z",
      "M7.55 4.25h.9v1.1h-.9V4.25zm0 1.85h.9v1.1h-.9V6.1zm0 1.85h.9v1.1h-.9V7.95zm0 1.85h.9v1.1h-.9V9.8zm0 1.85h.9v1.05h-.9v-1.05z",
    ],
  },
  add: {
    codepoint: "\uE710",
    paths: ["M7.25 3.5h1.5v3.75H12.5v1.5H8.75V12.5h-1.5V8.75H3.5v-1.5h3.75V3.5z"],
  },
  check: {
    codepoint: "\uE73E",
    paths: ["M6.6 11.4 3.2 8l1-1 2.4 2.4 5.2-5.2 1 1-6.2 6.2z"],
  },
  chevronDown: {
    codepoint: "\uE70D",
    paths: ["M3.4 6.2 8 10.6l4.6-4.4.9.9L8 12.4 2.5 7.1l.9-.9z"],
  },
  chevronRight: {
    codepoint: "\uE76C",
    paths: ["M6.2 3.4 10.6 8l-4.4 4.6-.9-.9L8.9 8 5.3 4.3l.9-.9z"],
  },
  /** Segoe Up arrow — sort ascending (E74A, same shape as the Up glyph). */
  arrowUp: {
    codepoint: "\uE74A",
    paths: ["M8 3.5 3.2 8.3h3.3v4.2h2.8V8.3h3.3L8 3.5z"],
  },
  /** Segoe Down arrow — sort descending (E74B). */
  arrowDown: {
    codepoint: "\uE74B",
    paths: ["M8 12.5 12.8 7.7H9.5V3.5H6.7v4.2H3.2L8 12.5z"],
  },
  /** Win11 排序隐喻：递减横条 + 下箭头（自定义形状，仅 SVG 渲染）。 */
  sort: {
    codepoint: "\uF000",
    svgOnly: true,
    paths: [
      "M2.5 3.5h9v1.5h-9V3.5z",
      "M2.5 7.25h6.5v1.5h-6.5v-1.5z",
      "M2.5 11h4v1.5h-4V11z",
      "M12.4 5.1l1.9 2.5h-1.1v3.4h-1.5V7.6h-1.1l1.8-2.5z",
    ],
  },
  /** Win11 分组隐喻：上下两组块以分隔线隔开（自定义形状，仅 SVG 渲染）。 */
  group: {
    codepoint: "\uF001",
    svgOnly: true,
    paths: [
      "M2.5 2.8h11v4h-11V2.8zm1.2 1.2v1.6h8.6V4H3.7z",
      "M2.5 9.2h11v4h-11V9.2zm1.2 1.2v1.6h8.6v-1.6H3.7z",
      "M2.2 7.5h11.6v1H2.2v-1z",
    ],
  },
  /**
   * Group-by toolbar metaphor: a two-tone ↑↓ arrow pair — muted up arrow on
   * the left, accent down arrow on the right (Win11 arrow-swap look).
   * AFM-drawn, SVG rendering only.
   */
  arrowSwap: {
    // AFM-internal ID (never rendered through Segoe because of svgOnly).
    codepoint: "\uF003",
    svgOnly: true,
    fills: [
      "var(--fluent-color-text-secondary)",
      "var(--fluent-color-fill-accent)",
    ],
    paths: [
      "M5 3 2.6 6.4h1.6V13h1.6V6.4h1.6L5 3z",
      "M11 13 8.6 9.6h1.6V3h1.6v6.6h1.6L11 13z",
    ],
  },
  /**
   * Win11 drill-through metaphor: a vertical axis pierces the nested
   * directory levels and lands on one flat row — the tree collapsed into a
   * single list. AFM-drawn, SVG rendering only.
   *
   * Two pairs of short bars flank the axis as the folder levels being passed
   * through; the wide bar at the bottom is the flattened result. Deliberately
   * free of any arrow: at 16 px an arrow collapses into a blob and reads as
   * "download" instead of "flatten". Distinct from density (three full-width
   * bars) and sort (descending bars + arrow).
   */
  drill: {
    codepoint: "\uF002",
    svgOnly: true,
    paths: [
      "M7.4 2h1.2v9H7.4z",
      "M2.2 2.6h4.2v1.5H2.2z",
      "M9.6 2.6h4.2v1.5H9.6z",
      "M2.9 5.6h3.5v1.5H2.9z",
      "M9.6 5.6h3.5v1.5H9.6z",
      "M1.7 11.4h12.6v1.8H1.7z",
    ],
  },

  /**
   * View-settings metaphor: three slider tracks with chunky knobs.
   * AFM-drawn, SVG rendering only — it must stay distinguishable from `sort`
   * (descending bars + arrow), `density` (three plain bars) and `filter`
   * (funnel), all of which sit in the same toolbar cluster.
   */
  tune: {
    // AFM-internal ID (never rendered through Segoe because of svgOnly).
    codepoint: "\uF004",
    svgOnly: true,
    paths: [
      "M2.4 2.95h11.2v1.3H2.4V2.95z",
      "M8.9 2h2.4v3.2H8.9V2z",
      "M2.4 7.35h11.2v1.3H2.4V7.35z",
      "M4.3 6.4h2.4v3.2H4.3V6.4z",
      "M2.4 11.75h11.2v1.3H2.4v-1.3z",
      "M10.2 10.8h2.4v3.2h-2.4v-3.2z",
    ],
  },
  /**
   * Segoe Save — floppy disk (write to disk). Used by every "save this view"
   * action; `check` stays reserved for menu selection state.
   *
   * Subpaths inside one `d` are wound in opposite directions so the body and
   * the label read as outlines (the renderer fills with the default nonzero
   * rule; separate <path> elements would paint solid).
   */
  save: {
    codepoint: "\uE74E",
    paths: [
      "M2.7 2.5h8l2.6 2.6v8.4H2.7V2.5zM3.9 12.3h8.2V5.7l-2-2H3.9v8.6z",
      "M6.3 3.7h3.4v2.6H6.3V3.7z",
      "M4.9 8.9h6.2v3.4H4.9V8.9zM6 11.3h4V10H6v1.3z",
    ],
  },
  /** Knowledge capability: open book (two pages, spine gap). AFM-drawn. */
  bookOpen: {
    // AFM-internal ID (never rendered through Segoe because of svgOnly).
    codepoint: "\uF005",
    svgOnly: true,
    paths: [
      "M2.6 3.3c2 0 3.6.4 4.7 1.1v8.3c-1.1-.7-2.7-1.1-4.7-1.1V3.3z",
      "M13.4 3.3c-2 0-3.6.4-4.7 1.1v8.3c1.1-.7 2.7-1.1 4.7-1.1V3.3z",
    ],
  },
  /** Tool-runtime capability: terminal window with `>_` prompt. AFM-drawn. */
  terminal: {
    // AFM-internal ID (never rendered through Segoe because of svgOnly).
    codepoint: "\uF006",
    svgOnly: true,
    paths: [
      "M2.2 2.9h11.6v10H2.2V2.9zM3.3 11.8h9.4V4H3.3v7.8z",
      "M4.6 5.5 7.1 7.9 4.6 10.3l.9.9L9 7.9 5.5 4.6z",
      "M9.2 9.1h3.3v1.3H9.2V9.1z",
    ],
  },

  /** Segoe Copy — clipboard duplicate. */
  copy: {
    codepoint: "\uE8C8",
    paths: [
      "M5.5 2.5h6.5v9H5.5v-9zm1.2 1.2v6.6h4.1V3.7H6.7zM3.5 4.8h1.2v8.2H10v1.2H3.5V4.8z",
    ],
  },
  /**
   * Copy path — the Segoe `copy` silhouette with a forward-slash path separator
   * drawn inside the front page. AFM-specific composite, so it is `svgOnly`:
   * reusing copy's E8C8 would render the plain Segoe copy glyph on Windows.
   */
  copyPath: {
    // AFM-internal ID (never rendered through Segoe because of svgOnly).
    codepoint: "\uF007",
    svgOnly: true,
    paths: [
      "M5.5 2.5h6.5v9H5.5v-9zm1.2 1.2v6.6h4.1V3.7H6.7z",
      "M3.5 4.8h1.2v8.2H10v1.2H3.5V4.8z",
      "M6.9 9.8 9.4 4h1.0L7.9 9.8z",
    ],
  },
  /** Segoe Cut — scissors. */
  cut: {
    codepoint: "\uE8C6",
    paths: [
      "M5.2 2.8a2 2 0 1 0 1.3 3.5L8 7.8l1.5-1.5A2 2 0 1 0 10.8 2.8a2 2 0 0 0-1.5.7L8 5l-1.3-1.5A2 2 0 0 0 5.2 2.8zm0 1.2a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6zm5.6 0a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6zM8 8.4 3.4 13l.9.9L8 10.2l3.7 3.7.9-.9L8 8.4z",
    ],
  },
  /** Segoe Paste. */
  paste: {
    codepoint: "\uE77F",
    paths: [
      "M6.2 2.5h3.6v1.2H12v10.3H4V3.7h2.2V2.5zm1.2 1.2v1.1h1.2V3.7H7.4zM5.2 5.8v6.8h5.6V5.8H5.2z",
    ],
  },
  /** Segoe Rename. */
  rename: {
    codepoint: "\uE8AC",
    paths: [
      "M9.2 2.8 3.5 8.5v2.8h2.8l5.7-5.7-2.8-2.8zm.9 1.1 1.7 1.7-4.6 4.6H4.7V8.5l4.6-4.6zM3.5 12.5h9v1.2h-9v-1.2z",
    ],
  },
  /** Segoe Link — copy path. */
  link: {
    codepoint: "\uE71B",
    paths: [
      "M6.2 7.1a2.4 2.4 0 0 1 0-3.4l1.5-1.5a2.4 2.4 0 0 1 3.4 3.4L9.8 6.9l-.9-.9 1.3-1.3a1.2 1.2 0 0 0-1.7-1.7L7.1 4.5a1.2 1.2 0 0 0 0 1.7l.6.6-.9.9-.6-.6zm3.6 1.8a2.4 2.4 0 0 1 0 3.4l-1.5 1.5a2.4 2.4 0 0 1-3.4-3.4L6.2 9.1l.9.9-1.3 1.3a1.2 1.2 0 0 0 1.7 1.7l1.5-1.5a1.2 1.2 0 0 0 0-1.7l-.6-.6.9-.9.6.6zM6.8 9.8l2.4-2.4.9.9-2.4 2.4-.9-.9z",
    ],
  },
  /** Segoe Refresh — circular arrow (F5 / toolbar). */
  refresh: {
    codepoint: "\uE72C",
    paths: [
      "M8 2.5A5.5 5.5 0 0 0 3.2 5.4l1.1.7A4.2 4.2 0 0 1 8 3.8c2.3 0 4.2 1.9 4.2 4.2S10.3 12.2 8 12.2A4.2 4.2 0 0 1 3.8 8H2.5a5.5 5.5 0 1 0 6.8-5.3V1.4L12 4.1 9.3 6.8V5.2A4 4 0 0 0 8 5z",
    ],
  },
  /** Segoe HardDrive — local fixed volumes. */
  hardDrive: {
    codepoint: "\uEDA2",
    paths: [
      "M2.5 4.2h11v3.2H2.5V4.2zm1.2 1.1v1h1.6v-1H3.7zm8.1 0a.7.7 0 1 0 0 1.4.7.7 0 0 0 0-1.4zM2.5 8.6h11v3.2H2.5V8.6zm1.2 1.1v1h1.6v-1H3.7zm8.1 0a.7.7 0 1 0 0 1.4.7.7 0 0 0 0-1.4z",
    ],
  },
  /** Segoe USB — removable media. */
  usbDrive: {
    codepoint: "\uE88E",
    paths: [
      "M6.2 2.4h3.6v2.2h1.5v9H4.7v-9h1.5V2.4zm1.2 1.2v1h1.2v-1H7.4zM5.9 5.8v6.2h4.2V5.8H5.9zm1.4 1.2h1.4v1.4H7.3V7zm0 2.2h1.4v1.4H7.3V9.2z",
    ],
  },
  /** Segoe CD — optical drives. */
  opticalDrive: {
    codepoint: "\uE958",
    paths: [
      "M8 2.4a5.6 5.6 0 1 0 0 11.2A5.6 5.6 0 0 0 8 2.4zm0 1.3a4.3 4.3 0 1 1 0 8.6 4.3 4.3 0 0 1 0-8.6zM8 6.2A1.8 1.8 0 1 0 8 9.8 1.8 1.8 0 0 0 8 6.2z",
    ],
  },
  /**
   * Safe eject — upward triangle over a tray line (ADR 0045). AFM-drawn
   * metaphor, SVG rendering only so Windows never maps it to a stray PUA.
   */
  eject: {
    // AFM-internal ID (never rendered through Segoe because of svgOnly).
    codepoint: "\uF008",
    svgOnly: true,
    paths: [
      "M8 2.2 4 7.4h2.4v4h3.2v-4H12L8 2.2z",
      "M3.4 12.6h9.2v1.2H3.4v-1.2z",
    ],
  },
  /** Segoe RecycleBin. */
  recycle: {
    codepoint: "\uE74D",
    paths: [
      "M6.2 2.6h3.6l.6 1.1h2.7v1.3H2.9V3.7h2.7l.6-1.1zm.7 1.2-.3.5H9.4l-.3-.5H6.9zM4.2 6.2h7.6l-.6 7.2H4.8L4.2 6.2zm1.4 1.3-.3 4.6h1.2l.3-4.6H5.6zm2.1 0v4.6h1.2V7.5H7.7zm2.1 0-.3 4.6h1.2l.3-4.6h-1.2z",
    ],
  },
  /** Segoe Desktop. */
  desktop: {
    codepoint: "\uE7F4",
    paths: [
      "M2.5 3.2h11v7.2H8.8v1.2H11v1.2H5v-1.2h2.2V10.4H2.5V3.2zm1.2 1.2v4.8h8.6V4.4H3.7z",
    ],
  },
  /** Segoe Download. */
  download: {
    codepoint: "\uE896",
    paths: [
      "M7.25 2.5h1.5v6.1l2.1-2.1.9.9L8 11.15 3.9 7.4l.9-.9 2.45 2.1V2.5zM3.5 12.2h9v1.3h-9v-1.3z",
    ],
  },
  /** Segoe Photo. */
  picture: {
    codepoint: "\uEB9F",
    paths: [
      "M2.5 3.5h11v9H2.5v-9zm1.2 1.2v6.6h8.6V4.7H3.7zm1.6 1.1a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2zm-.3 5.2 2.1-2.5 1.5 1.4 2.2-2.8 2.4 3.9H5z",
    ],
  },
  /** Segoe MusicNote. */
  musicNote: {
    codepoint: "\uE8D6",
    paths: [
      "M10.2 2.5v6.1a2.3 2.3 0 1 1-1.2-2V5.2l3.7-1.1V2.8L10.2 2.5zM6.3 9.2a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2z",
    ],
  },
  /** Segoe Video. */
  video: {
    codepoint: "\uE714",
    paths: [
      "M2.5 4.2h7.2v7.6H2.5V4.2zm1.2 1.2v5.2h4.8V5.4H3.7zm7.4.3 3.4-1.6v8.2l-3.4-1.6V5.7z",
    ],
  },
  /** Segoe Library. */
  library: {
    codepoint: "\uE8F1",
    paths: [
      "M2.5 3.2h2.2v9.6H2.5V3.2zm3.4 0h2.2v9.6H5.9V3.2zm3.4 0H13l-1.6 9.6H9.3L10.7 3.2z",
    ],
  },
  /**
   * Special-entry glyphs (no system shell icon exists for these kinds).
   * These three are svgOnly: they are AFM-specific metaphors, not Segoe symbols.
   * Reuse the existing Segoe `link` glyph for symlinks / junctions so rows
   * match the icon already shown in PreviewPane.
   */
  /** Windows `.lnk` shortcut: page + jump arrow. */
  shortcut: {
    // AFM-internal ID (never rendered through Segoe because of svgOnly).
    codepoint: "\uE900",
    svgOnly: true,
    paths: [
      "M2.8 2.4h5.3l2.7 2.7v3.3H9.5V5.9H8.2V3.7H4.1v5.1h2.8v1.3H2.8V2.4z",
      "M9.4 9.1h1.4v3.2l1.3-1.3 1 1-2.9 2.9-2.9-2.9 1-1 1.3 1.3V9.1z",
    ],
  },
  /** Provider bookmark / URL entry: ribbon bookmark. */
  bookmark: {
    codepoint: "\uE901",
    svgOnly: true,
    paths: [
      "M4.2 2.3h7.6v11.4L8 10.9l-3.8 2.8V2.3zm1.3 1.3v8.3L8 10l2.5 1.9V3.6H5.5z",
    ],
  },
  /** Provider virtual / backend entry: cloud over three backend nodes. */
  provider: {
    codepoint: "\uE902",
    svgOnly: true,
    paths: [
      "M5.2 4.9a2.8 2.8 0 0 1 5.4-.8A2.6 2.6 0 0 1 12.5 8.6H4.2a2.3 2.3 0 0 1 1-3.7z",
      "M3.5 10.4h2.2v2.2H3.5v-2.2zm3.4 0h2.2v2.2H6.9v-2.2zm3.4 0h2.2v2.2h-2.2v-2.2z",
    ],
  },
  /** Vault ref row (ADR 0016): padlock. */
  lock: {
    codepoint: "\uE72E",
    svgOnly: true,
    paths: [
      "M5.25 5a2.75 2.75 0 0 1 5.5 0v2h1.25v7H4v-7h1.25V5zM6.5 5v2h3V5a1.5 1.5 0 0 0-3 0z",
    ],
  },
  /** Segoe Microphone — voice input (ADR 0018). */
  mic: {
    codepoint: "\uE720",
    paths: [
      "M8 2.5a2 2 0 0 1 2 2v4a2 2 0 1 1-4 0v-4a2 2 0 0 1 2-2z",
      "M3.8 6.5v2a4.2 4.2 0 0 0 3.5 4.15V15h1.4v-2.35A4.2 4.2 0 0 0 12.2 8.5v-2h-1.3v2a2.9 2.9 0 0 1-5.8 0v-2H3.8z",
    ],
  },
  /** Segoe Help — in-app help & guidance entry. */
  help: {
    codepoint: "\uE897",
    paths: [
      "M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zm0 1.3a4.2 4.2 0 1 1 0 8.4 4.2 4.2 0 0 1 0-8.4zM8 4.6a1.7 1.7 0 0 1 1.7 1.7l-1.2.5c-.1-.5-.3-.8-.7-.8-.5 0-.8.3-.8.7 0 .4.2.6.7.9.7.4 1 .9 1 1.7v.3H7.4v-.3c0-.4-.2-.6-.7-.9-.6-.4-.9-.9-.9-1.6A1.8 1.8 0 0 1 8 4.6zM7.4 10.6h1.2v1.2H7.4v-1.2z",
    ],
  },
  /** Segoe Filter — funnel (type filter trigger). */
  filter: {
    codepoint: "\uE71C",
    paths: [
      "M2.5 3h11v1.7l-4.2 3.5v4.3l-2.6-1.3V8.2L2.5 4.7V3zm1.2 1.2v.9l4.2 3.5v2.9l.2.1V8.6l4.2-3.5v-.9H3.7z",
    ],
  },
  /** Segoe Code — angle brackets (code category). */
  code: {
    codepoint: "\uE943",
    paths: [
      "M5.3 4.1 1.8 8l3.5 3.9.9-.8L3.6 8l2.6-3.1-.9-.8zm5.4 0-.9.8L12.4 8l-2.6 3.1.9.8L14.2 8l-3.5-3.9zM8.9 3.5 7.7 3.8l-1.2 8.7 1.2.2 1.2-9.2z",
    ],
  },
};

export const NAV_ICON_BY_ID: Record<string, FluentGlyphId> = {
  navigator: "folderOpen",
  discovery: "search",
  providers: "cloud",
  "work-groups": "viewAll",
  projects: "board",
  ai: "flash",
  extensions: "puzzle",
  settings: "settings",
  health: "heartPulse",
  help: "help",
};

export const SETTINGS_ICON_BY_KEY: Record<string, FluentGlyphId> = {
  "core.language": "globe",
  "core.theme": "color",
  "core.defaultLocation": "home",
  "core.projectsRoot": "board",
  "core.startupPage": "flash",
  "core.showHidden": "eye",
  "core.listDensity": "density",
  "core.navigatorViewMode": "view",
  "core.openTool.vscode.enabled": "puzzle",
  "core.openTool.vscode.path": "puzzle",
  "core.openTool.cursor.enabled": "puzzle",
  "core.openTool.cursor.path": "puzzle",
  "core.openTool.trae.enabled": "puzzle",
  "core.openTool.trae.path": "puzzle",
  "core.openTool.qoder.enabled": "puzzle",
  "core.openTool.qoder.path": "puzzle",
  "core.everythingPreferred": "search",
  "core.extensionsEnabled": "puzzle",
  "core.launchAtStartup": "flash",
  "core.launchAtStartupHidden": "eye",
  "core.closeBehavior": "close",
  "core.discoveryBlacklist": "search",
  "power.confirmBeforeDelete": "shield",
  "power.perPathOverridesEnabled": "flash",
  "power.navigatorLoadSystemView": "eye",
  "power.shortcutGuideEnabled": "commands",
  "experimental.debugStatusInTitlebar": "bug",
  "experimental.previewPane": "eye",
  "preview.externalProvider": "eye",
};

export function settingsIconForKey(key: string): FluentGlyphId {
  return SETTINGS_ICON_BY_KEY[key] ?? "settings";
}

export const COMMAND_GROUP_ICON: Record<string, FluentGlyphId> = {
  Navigate: "folderOpen",
  View: "view",
  Actions: "flash",
};

export function commandGroupIcon(group: string): FluentGlyphId {
  return COMMAND_GROUP_ICON[group] ?? "commands";
}

export function entryKindIcon(isDir: boolean): FluentGlyphId {
  return isDir ? "folder" : "document";
}
