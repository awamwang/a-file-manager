// SPDX-License-Identifier: GPL-3.0-or-later
export type DiscoveryEngine = "everything" | "spotlight" | "fallback" | "unavailable";

export type DiscoveryHit = {
  name: string;
  path: string;
  isDir: boolean;
};

export type DiscoverySearchResult = {
  query: string;
  engine: DiscoveryEngine;
  totalCount: number;
  offset: number;
  hits: DiscoveryHit[];
};

/** 备用索引是占位实现，空列表不能代表实际查询结果。 */
export function isIndexedEngine(engine: DiscoveryEngine): boolean {
  return engine === "everything" || engine === "spotlight";
}
