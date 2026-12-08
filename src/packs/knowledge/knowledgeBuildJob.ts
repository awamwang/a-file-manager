/** 建库作业表单校验（纯逻辑，供扩展页与门禁共用）。 */

export type BuildJobForm = {
  sourcePath: string;
  workCopyPath: string;
  /** 与索引配置 power.awamKnowledgeSourceId 同源，不在建库区另存。 */
  sourceId: string;
  /** 与索引配置 power.awamKnowledgeDataRoot 同源，不在建库区另存。 */
  dataRoot: string;
};

export const KNOWLEDGE_SOURCE_ID_SETTING = "power.awamKnowledgeSourceId";
export const KNOWLEDGE_DATA_ROOT_SETTING = "power.awamKnowledgeDataRoot";

function pathKey(p: string): string {
  return p.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** 由数据根 + 源 id 推导默认工作副本路径（正斜杠，便于跨平台展示）。 */
export function defaultWorkCopyPath(dataRoot: string, sourceId: string): string {
  const root = dataRoot.trim().replace(/[/\\]+$/, "");
  const id = sourceId.trim();
  if (!root || !id) return "";
  return `${root}/${id}`;
}

/**
 * 从已加载的索引配置取值；工作副本仅在为空时用默认路径填充，避免覆盖用户手改。
 */
export function syncBuildJobFromIndexConfig(
  loaded: Record<string, unknown>,
  current: { workCopyPath: string },
): { sourceId: string; dataRoot: string; workCopyPath: string } {
  const sourceId = String(loaded[KNOWLEDGE_SOURCE_ID_SETTING] ?? "").trim();
  const dataRoot = String(loaded[KNOWLEDGE_DATA_ROOT_SETTING] ?? "").trim();
  const derived = defaultWorkCopyPath(dataRoot, sourceId);
  const workCopyPath = current.workCopyPath.trim() || derived;
  return { sourceId, dataRoot, workCopyPath };
}

export function validateBuildJobForm(form: BuildJobForm): string | null {
  if (!form.sourceId.trim()) {
    return "sourceIdRequired";
  }
  if (!form.sourcePath.trim()) {
    return "sourcePathRequired";
  }
  if (!form.workCopyPath.trim()) {
    return "workCopyPathRequired";
  }
  if (!form.dataRoot.trim()) {
    return "dataRootRequired";
  }
  const source = pathKey(form.sourcePath);
  const dataRoot = pathKey(form.dataRoot);
  const workCopy = pathKey(form.workCopyPath);
  if (source && dataRoot && source === dataRoot) {
    return "sourcePathSameAsDataRoot";
  }
  if (source && workCopy && source === workCopy) {
    return "sourcePathSameAsWorkCopy";
  }
  return null;
}