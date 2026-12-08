/** 建库作业表单校验（纯逻辑，供扩展页与门禁共用）。 */

export type BuildJobForm = {
  sourcePath: string;
  workCopyPath: string;
  sourceId: string;
  dataRoot: string;
};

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
  return null;
}