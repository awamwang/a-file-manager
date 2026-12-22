// SPDX-License-Identifier: GPL-3.0-or-later
/** Discrete icon-size steps offered by the folder view panel. */

export const FOLDER_ICON_SIZE_CHOICES: readonly number[] = [16, 24, 32, 48, 64, 96, 128, 256];

/** Nearest offered step. Ties keep the smaller size. */
export function nearestFolderIconSize(size: number): number {
  const first = FOLDER_ICON_SIZE_CHOICES[0]!;
  if (!Number.isFinite(size)) return first;
  let best = first;
  let bestDist = Math.abs(size - best);
  for (const choice of FOLDER_ICON_SIZE_CHOICES) {
    const dist = Math.abs(size - choice);
    if (dist < bestDist) {
      best = choice;
      bestDist = dist;
    }
  }
  return best;
}

/** Slider index for a pixel size (off-ladder values snap to the nearest step). */
export function folderIconSizeIndex(size: number): number {
  const index = FOLDER_ICON_SIZE_CHOICES.indexOf(nearestFolderIconSize(size));
  return index < 0 ? 0 : index;
}

/** Pixel size for a slider index, clamped to the offered steps. */
export function folderIconSizeFromIndex(index: number): number {
  const last = FOLDER_ICON_SIZE_CHOICES.length - 1;
  const clamped = Math.min(last, Math.max(0, Math.round(index)));
  return FOLDER_ICON_SIZE_CHOICES[clamped]!;
}
