/** 建库作业表单校验（纯逻辑，供扩展页与门禁共用）。 */

export type BuildJobForm = {
  sourcePath: string;
  workCopyPath: string;
  sourceId: string;
  dataRoot: string;
};

function pathKey(p: string): string {
  return p.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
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