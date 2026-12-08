// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR-0023: one glyph per capability backend.
 *
 * The Overview cards and each capability's own settings section (nav row +
 * panel header) read from this ONE table, so the two can never drift: the icon
 * a user clicks in Overview is the icon they land on.
 *
 * `sectionIds` is **optional and plural** on purpose:
 * - Optional, because the central "Service config" section was retired (21040e8:
 *   config moved into each pack's own page). A capability that ends up with no
 *   section of its own must still paint its Overview card, so it simply omits
 *   the field instead of carrying a dead section id forever.
 * - Plural, because one capability can be configured from more than one page:
 *   `awam.file-gateway` is reached both from the generic Providers section and
 *   from the pack's own "Resource Gateway" page, and both must wear `provider`.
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
  /**
   * Extensions sections that configure the capability, if it still has any.
   * Every id here must be a real section — declared in `ExtensionsView`'s
   * `STATIC_SECTIONS` or by a `packs/<dir>/pack.json` `extensionsSections`
   * entry (`scripts/check-fluent-icons.mjs` fails on a dead id).
   */
  sectionIds?: readonly string[];
  /** Glyph shared by the Overview card and every section above. */
  icon: FluentGlyphId;
};

export const CAPABILITY_ICONS: readonly CapabilityIconDef[] = [
  {
    packId: "awam.file-gateway",
    // Generic Providers page + the pack's own Resource Gateway page.
    sectionIds: ["providers", "file-gateway"],
    icon: "provider",
  },
  {
    packId: "awam.knowledge",
    // The retired "config" section is gone; this pack ships its own page.
    sectionIds: ["knowledge"],
    icon: "bookOpen",
  },
  { packId: "awam.tool-runtime", sectionIds: ["tool-runtime"], icon: "terminal" },
  { packId: "awam.ditto", sectionIds: ["ditto"], icon: "copy" },
];

/** Pack-contributed sections without an entry keep the generic puzzle piece. */
const SECTION_FALLBACK: FluentGlyphId = "puzzle";

export function capabilityIconForPack(packId: string): FluentGlyphId {
  return CAPABILITY_ICONS.find((cap) => cap.packId === packId)?.icon ?? SECTION_FALLBACK;
}

export function capabilityIconForSection(sectionId: string): FluentGlyphId {
  return (
    CAPABILITY_ICONS.find((cap) => cap.sectionIds?.includes(sectionId))?.icon ??
    SECTION_FALLBACK
  );
}

/**
 * Every section the capability behind `sectionId` owns — including `sectionId`
 * itself. Lets a generic section (Providers) offer a link to the pack's own,
 * fuller page without hardcoding that pack's id or section name.
 */
export function capabilitySectionIds(sectionId: string): readonly string[] {
  return CAPABILITY_ICONS.find((cap) => cap.sectionIds?.includes(sectionId))?.sectionIds ?? [];
}
