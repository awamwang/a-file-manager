// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Navigator type filter — filter the visible rows by file type.
 *
 * Two-level model (like modern store filters):
 *  - **Major categories** — folder / image / video / audio / document /
 *    archive / code / other. A registry maps extensions to categories.
 *  - **Specific types** — the extensions actually present in the pane's rows,
 *    collected dynamically per category (facets). Selecting a specific type
 *    refines its category; the category must be selected for any of its
 *    types to apply.
 *
 * The category → extension registry starts from the built-in defaults below
 * and can be overridden by the `core.typeCategoryExtensions` setting
 * (edited in Settings → File types; JSON object, empty = built-in defaults).
 * Per-category semantics: a category present in the config is pinned to that
 * list; absent categories keep the built-in default.
 *
 * The selection is view state: it survives navigation (so it keeps filtering
 * while the user walks a drill-through tree) and it is NOT a global preference.
 * It becomes persistent only when the user saves a folder view — the saved view
 * carries `filterCategories` / `filterExtensions` (see `folderViewCore.ts`), and
 * opening that folder restores the selection through `setTypeFilterSelection`.
 *
 * Pure helpers are exported for the gate (`navigator-type-filter-checks.ts`).
 */

import { computed, ref, shallowRef } from "vue";
import { entryExtension } from "./entryType.ts";
import type { NavigatorEntry } from "./navigatorBrowse.ts";

/** Minimal row shape the pure logic needs (real and mock entries satisfy it). */
export type TypeFilterEntryLike = Pick<NavigatorEntry, "kind" | "name">;

export type TypeFilterCategoryKey =
  | "folder"
  | "image"
  | "video"
  | "audio"
  | "document"
  | "archive"
  | "code"
  | "other";

/** Settings key holding the JSON category→extensions override map. */
export const TYPE_CATEGORY_EXTENSIONS_SETTING_KEY = "core.typeCategoryExtensions";

/** Categories whose extension lists are editable (folder/other are structural). */
export type EditableTypeCategory = Exclude<TypeFilterCategoryKey, "folder" | "other">;

export const EDITABLE_TYPE_CATEGORIES: readonly EditableTypeCategory[] = [
  "image",
  "video",
  "audio",
  "document",
  "archive",
  "code",
];

/** Display order of the major categories (folders first, catch-all last). */
export const TYPE_FILTER_CATEGORY_ORDER: readonly TypeFilterCategoryKey[] = [
  "folder",
  "image",
  "video",
  "audio",
  "document",
  "archive",
  "code",
  "other",
];

/** i18n key per category — shared by the toolbar popover and the view panel. */
export const TYPE_CATEGORY_LABEL_KEYS: Record<TypeFilterCategoryKey, string> = {
  folder: "navigator.typeCatFolder",
  image: "navigator.typeCatImage",
  video: "navigator.typeCatVideo",
  audio: "navigator.typeCatAudio",
  document: "navigator.typeCatDocument",
  archive: "navigator.typeCatArchive",
  code: "navigator.typeCatCode",
  other: "navigator.typeCatOther",
};

/** i18n key of one category label; unknown keys fall back to the catch-all. */
export function typeCategoryLabelKey(key: string): string {
  return (
    TYPE_CATEGORY_LABEL_KEYS[key as TypeFilterCategoryKey] ??
    "navigator.typeCatOther"
  );
}

/** Built-in extension registry per category ("folder" / "other" are structural). */
export const DEFAULT_CATEGORY_EXTENSIONS: Record<EditableTypeCategory, readonly string[]> = {
  image: [
    "png", "jpg", "jpeg", "gif", "bmp", "webp", "svg", "ico", "tif", "tiff",
    "heic", "avif", "raw", "cr2", "nef",
  ],
  video: [
    "mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "mpg", "mpeg",
    "3gp",
  ],
  audio: [
    "mp3", "wav", "flac", "aac", "ogg", "m4a", "wma", "aiff", "opus", "mid",
    "midi",
  ],
  document: [
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "rtf",
    "odt", "ods", "odp", "csv", "epub",
  ],
  archive: [
    "zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz", "iso", "cab",
  ],
  code: [
    "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "java", "c", "h", "cpp",
    "hpp", "cs", "go", "rs", "rb", "php", "sh", "bat", "ps1", "html", "css",
    "json", "xml", "yml", "yaml", "toml", "sql", "lua", "kt", "swift", "vue",
  ],
};

function buildExtensionSets(
  source: Record<EditableTypeCategory, readonly string[]>,
): Record<EditableTypeCategory, Set<string>> {
  const sets = {} as Record<EditableTypeCategory, Set<string>>;
  for (const category of EDITABLE_TYPE_CATEGORIES) {
    sets[category] = new Set(source[category]);
  }
  return sets;
}

let categoryExtensionSets = buildExtensionSets(DEFAULT_CATEGORY_EXTENSIONS);

/** Trim, lowercase, and strip a leading dot from one extension token. */
function normalizeExtensionToken(token: string): string {
  return token.trim().toLowerCase().replace(/^\.+/, "");
}

/** Split free text (comma / space / newline separated) into a clean list. */
export function normalizeExtensionInputText(text: string): string[] {
  const seen = new Set<string>();
  for (const token of text.split(/[\s,;]+/)) {
    const ext = normalizeExtensionToken(token);
    if (ext) seen.add(ext);
  }
  return [...seen];
}

/**
 * Parse the persisted JSON config (`{category: [ext, ...]}`). Empty string,
 * invalid JSON, non-object values, unknown categories, and empty lists are
 * ignored — anything unusable falls back to the built-in defaults.
 */
export function parseTypeCategoryOverridesConfig(
  raw: unknown,
): Partial<Record<EditableTypeCategory, string[]>> {
  let parsed: unknown = raw;
  if (typeof parsed === "string") {
    const text = parsed.trim();
    if (!text) return {};
    try {
      parsed = JSON.parse(text);
    } catch {
      return {};
    }
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }
  const source = parsed as Record<string, unknown>;
  const result: Partial<Record<EditableTypeCategory, string[]>> = {};
  for (const category of EDITABLE_TYPE_CATEGORIES) {
    const list = source[category];
    if (!Array.isArray(list)) continue;
    const extensions = normalizeExtensionInputText(
      list.map((item) => (typeof item === "string" ? item : "")).join(" "),
    );
    if (extensions.length) result[category] = extensions;
  }
  return result;
}

/**
 * Bumped whenever the effective registry changes, so computed facets that
 * depend on the (non-reactive) registry re-run after a settings edit.
 */
export const typeCategoryOverridesVersion = ref(0);

/**
 * Replace the registry: categories present in `overrides` are pinned to their
 * list; the rest reset to the built-in defaults. Idempotent.
 */
export function applyTypeCategoryOverrides(
  overrides: Partial<Record<EditableTypeCategory, readonly string[]>>,
): void {
  const next = buildExtensionSets(DEFAULT_CATEGORY_EXTENSIONS);
  for (const category of EDITABLE_TYPE_CATEGORIES) {
    const list = overrides[category];
    if (!list || !list.length) continue;
    const extensions = list.map(normalizeExtensionToken).filter(Boolean);
    if (extensions.length) next[category] = new Set(extensions);
  }
  categoryExtensionSets = next;
  typeCategoryOverridesVersion.value += 1;
}

/** Read the override map from settings values and apply it (bootstrap + save). */
export function applyTypeCategoryOverridesFromValues(
  values: Record<string, unknown>,
): void {
  applyTypeCategoryOverrides(
    parseTypeCategoryOverridesConfig(values[TYPE_CATEGORY_EXTENSIONS_SETTING_KEY]),
  );
}

/** Restore the built-in registry. */
export function resetTypeCategoryOverrides(): void {
  applyTypeCategoryOverrides({});
}

/** Effective extension list of a category (override when pinned, else default). */
export function typeCategoryExtensionList(category: EditableTypeCategory): string[] {
  return [...categoryExtensionSets[category]];
}

/**
 * Panel helper: merge one category override into the persisted raw config.
 * `extensions = null` (or an empty list) removes the override so the category
 * falls back to the built-in default. Returns "" when nothing stays pinned.
 */
export function mergeTypeCategoryOverrideConfig(
  existingRaw: string,
  category: EditableTypeCategory,
  extensions: readonly string[] | null,
): string {
  const current = parseTypeCategoryOverridesConfig(existingRaw);
  if (extensions && extensions.length) {
    current[category] = normalizeExtensionInputText(extensions.join(" "));
  } else {
    delete current[category];
  }
  const entries = Object.entries(current);
  if (!entries.length) return "";
  return JSON.stringify(Object.fromEntries(entries));
}

/** Category for an extension; everything unregistered lands in "other". */
export function typeCategoryForExtension(ext: string): TypeFilterCategoryKey {
  const key = ext.trim().toLowerCase();
  for (const category of TYPE_FILTER_CATEGORY_ORDER) {
    if (category === "folder" || category === "other") continue;
    if (categoryExtensionSets[category].has(key)) return category;
  }
  return "other";
}

/** Category of a row: folders are their own category, files go by extension. */
export function entryTypeCategory(
  kind: string,
  name: string,
): TypeFilterCategoryKey {
  if (kind === "dir") return "folder";
  return typeCategoryForExtension(entryExtension(name));
}

/* —— Facets: what the current rows actually contain (dynamic) —— */

export type TypeFacetExtension = { ext: string; count: number };
export type TypeFacet = {
  key: TypeFilterCategoryKey;
  count: number;
  /** Extensions present in the rows, most common first. */
  extensions: TypeFacetExtension[];
};

/**
 * Collect the type facets of `entries`: only categories that are actually
 * present, and within each only the extensions actually present — the
 * specific-type level is always derived from the current rows.
 */
export function collectTypeFacets(
  entries: readonly TypeFilterEntryLike[],
): TypeFacet[] {
  const counts = new Map<TypeFilterCategoryKey, number>();
  const extCounts = new Map<string, number>();
  for (const entry of entries) {
    const category = entryTypeCategory(entry.kind, entry.name);
    counts.set(category, (counts.get(category) ?? 0) + 1);
    if (entry.kind !== "dir") {
      const ext = entryExtension(entry.name);
      if (ext) extCounts.set(ext, (extCounts.get(ext) ?? 0) + 1);
    }
  }
  const facets: TypeFacet[] = [];
  for (const key of TYPE_FILTER_CATEGORY_ORDER) {
    const count = counts.get(key);
    if (!count) continue;
    const extensions = [...extCounts.entries()]
      .filter(([ext]) => typeCategoryForExtension(ext) === key)
      .map(([ext, extCount]) => ({ ext, count: extCount }))
      .sort((a, b) => b.count - a.count || a.ext.localeCompare(b.ext));
    facets.push({ key, count, extensions });
  }
  return facets;
}

/* —— Selection semantics —— */

/** A selection filters only when at least one category is picked. */
export function isTypeFilterActive(
  categories: readonly string[],
  _extensions: readonly string[],
): boolean {
  return categories.length > 0;
}

/**
 * Whether one row survives the selection.
 *
 * - filter off → everything matches.
 * - folders match only when the "folder" category is picked.
 * - a file matches when its category is picked AND (no specific type of that
 *   category is picked, or its own extension is one of them).
 */
export function entryMatchesTypeFilter(
  entry: TypeFilterEntryLike,
  categories: readonly string[],
  extensions: readonly string[],
): boolean {
  if (!isTypeFilterActive(categories, extensions)) return true;
  if (entry.kind === "dir") return categories.includes("folder");
  const category = entryTypeCategory(entry.kind, entry.name);
  if (!categories.includes(category)) return false;
  const picked = extensions.filter(
    (ext) => typeCategoryForExtension(ext) === category,
  );
  if (picked.length === 0) return true;
  return picked.includes(entryExtension(entry.name));
}

/** Convenience: filter a row array with the given selection. */
export function filterEntriesByType<T extends TypeFilterEntryLike>(
  entries: readonly T[],
  categories: readonly string[],
  extensions: readonly string[],
): T[] {
  if (!isTypeFilterActive(categories, extensions)) return [...entries];
  return entries.filter((entry) =>
    entryMatchesTypeFilter(entry, categories, extensions),
  );
}

function orderedCategories(keys: readonly string[]): string[] {
  return TYPE_FILTER_CATEGORY_ORDER.filter((key) => keys.includes(key));
}

/**
 * Selection invariant: extensions only refine selected categories. Dropping a
 * category silently drops its refinements; duplicates collapse in first-seen
 * order. Pure — the actions run it after every change.
 */
export function normalizeTypeFilterSelection(
  categories: readonly string[],
  extensions: readonly string[],
): { categories: string[]; extensions: string[] } {
  const seenCategories = new Set<string>();
  for (const key of categories) {
    if ((TYPE_FILTER_CATEGORY_ORDER as readonly string[]).includes(key)) {
      seenCategories.add(key);
    }
  }
  const seenExtensions = new Set<string>();
  for (const ext of extensions) {
    const key = ext.trim().toLowerCase();
    if (!key || seenExtensions.has(key)) continue;
    if (!seenCategories.has(typeCategoryForExtension(key))) continue;
    seenExtensions.add(key);
  }
  return {
    categories: orderedCategories([...seenCategories]),
    extensions: [...seenExtensions],
  };
}

/* —— Reactive session state —— */

export const typeFilterCategories = ref<string[]>([]);
export const typeFilterExtensions = ref<string[]>([]);
export const typeFilterDialogOpen = ref(false);

/**
 * The rows the dialog's facets describe — the primary pane's unfiltered row
 * source (search hits / drill rows / folder listing). NavigatorView keeps
 * this in sync; the dialog only reads it.
 */
export const typeFilterFacetEntries = shallowRef<readonly TypeFilterEntryLike[]>(
  [],
);

export const typeFilterActive = computed(() =>
  isTypeFilterActive(typeFilterCategories.value, typeFilterExtensions.value),
);

/** Replace the facet source (called by NavigatorView on row-source change). */
export function setTypeFilterFacetEntries(
  entries: readonly TypeFilterEntryLike[],
): void {
  typeFilterFacetEntries.value = entries;
}

export function toggleTypeFilterCategory(key: string): void {
  const categories = new Set(typeFilterCategories.value);
  if (categories.has(key)) {
    categories.delete(key);
  } else {
    categories.add(key);
  }
  const next = normalizeTypeFilterSelection(
    [...categories],
    typeFilterExtensions.value,
  );
  typeFilterCategories.value = next.categories;
  typeFilterExtensions.value = next.extensions;
}

export function toggleTypeFilterExtension(ext: string): void {
  const key = ext.trim().toLowerCase();
  if (!key) return;
  const extensions = new Set(typeFilterExtensions.value);
  const categories = new Set(typeFilterCategories.value);
  if (extensions.has(key)) {
    extensions.delete(key);
  } else {
    extensions.add(key);
    // A specific type implies its category (auto-check the parent) — the
    // invariant below would otherwise drop the orphan refinement.
    categories.add(typeCategoryForExtension(key));
  }
  const next = normalizeTypeFilterSelection(
    [...categories],
    [...extensions],
  );
  typeFilterCategories.value = next.categories;
  typeFilterExtensions.value = next.extensions;
}

export function clearTypeFilter(): void {
  typeFilterCategories.value = [];
  typeFilterExtensions.value = [];
}

/**
 * Replace the whole selection (restoring a folder view's saved filter).
 *
 * Runs the same invariant as every other mutation, so a saved selection that
 * names a dropped category or an extension outside its category is repaired
 * rather than applied verbatim.
 */
export function setTypeFilterSelection(
  categories: readonly string[],
  extensions: readonly string[],
): void {
  const next = normalizeTypeFilterSelection(categories, extensions);
  typeFilterCategories.value = next.categories;
  typeFilterExtensions.value = next.extensions;
}

export function closeTypeFilterDialog(): void {
  typeFilterDialogOpen.value = false;
}

export function toggleTypeFilterDialog(): void {
  typeFilterDialogOpen.value = !typeFilterDialogOpen.value;
}
