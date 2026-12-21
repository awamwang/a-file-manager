// SPDX-License-Identifier: GPL-3.0-or-later

export function selectionInPane(ordered: string[], selected: string[]): string[] {
  if (!ordered.length || !selected.length) return [];
  if (selected.length === 1) return ordered.includes(selected[0]!) ? [...selected] : [];
  const visible = new Set(ordered);
  return selected.filter((path) => visible.has(path));
}

export function createNavigationSequence() {
  let epoch = 0;
  return () => {
    const request = ++epoch;
    return () => request === epoch;
  };
}
