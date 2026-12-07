// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR-0023: one glyph per capability backend.
 *
 * The Overview cards and each capability's own settings section (nav row +
 * panel header) read from this ONE table, so the two can never drift: the icon
 * a user clicks in Overview is the icon they land on.
 *
 * Glyph choices (all validated at 14 px):
 * - `provider` — cloud above backend nodes: the gateway maps local entries onto
 *   remote / virtual roots.
 * - `bookOpen` — indexed content: the knowledge capability is a corpus, not a
 *   generic search box.
 * - `terminal` — a prompt: the runtime executes external tools.
 */
import type { FluentGlyphId } from "../icons/glyphs.ts";

export type CapabilityIconDef = {
  /** Pack that serves the capability. */
  packId: string;
  /** Extensions section that configures it. */
  sectionId: string;
  /** Glyph shared by the Overview card and the section. */
  icon: FluentGlyphId;
};

export const CAPABILITY_ICONS: readonly CapabilityIconDef[] = [
  { packId: "awam.file-gateway", sectionId: "providers", icon: "provider" },
  { packId: "awam.knowledge", sectionId: "config", icon: "bookOpen" },
  { packId: "awam.tool-runtime", sectionId: "tool-runtime", icon: "terminal" },
  { packId: "awam.ditto", sectionId: "ditto", icon: "copy" },
];

/** Pack-contributed sections without an entry keep the generic puzzle piece. */
const SECTION_FALLBACK: FluentGlyphId = "puzzle";

export function capabilityIconForPack(packId: string): FluentGlyphId {
  return CAPABILITY_ICONS.find((cap) => cap.packId === packId)?.icon ?? SECTION_FALLBACK;
}

export function capabilityIconForSection(sectionId: string): FluentGlyphId {
  return (
    CAPABILITY_ICONS.find((cap) => cap.sectionId === sectionId)?.icon ?? SECTION_FALLBACK
  );
}
