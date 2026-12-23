// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TransferKind {
    Created,
    Moved,
    Replaced,
    MovedReplace,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TransferChange {
    pub from: String,
    pub to: String,
    pub kind: TransferKind,
}

impl TransferChange {
    pub(super) fn new(src: &Path, dest: &Path, is_move: bool, replace: bool) -> Self {
        Self {
            from: display_path(src),
            to: display_path(dest),
            kind: match (is_move, replace) {
                (false, false) => TransferKind::Created,
                (false, true) => TransferKind::Replaced,
                (true, false) => TransferKind::Moved,
                (true, true) => TransferKind::MovedReplace,
            },
        }
    }
}

impl FileOpsResult {
    // 仅测试使用：发布构建不产生 dead_code 告警。
    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn into_paths(self) -> Result<Vec<String>, String> {
        match self.error {
            Some(error) => Err(error),
            None => Ok(self.paths),
        }
    }
}

impl MergeRun {
    pub(super) fn record(&mut self, src: &Path, plan: &DestPlan, is_move: bool, plain: bool) {
        let change = TransferChange::new(src, &plan.path, is_move, plan.replace);
        if plain && !plan.replace {
            let op = if is_move {
                RollbackOp::MoveBack {
                    created_dest: plan.path.clone(),
                    original_src: src.to_owned(),
                }
            } else {
                RollbackOp::DeleteCreated(plan.path.clone())
            };
            self.rollback.push((self.changes.len(), op));
        }
        self.created.push(change.to.clone());
        self.changes.push(change);
    }

    pub(super) fn finish(mut self, status: Result<(), String>, cancelled: bool) -> FileOpsResult {
        let mut result = if cancelled {
            // 同一批后续覆盖了先前的创建项时，不能再按旧路径删除或移回。
            let mut protected = std::collections::HashSet::new();
            let mut reverted = vec![false; self.changes.len()];
            for (index, change) in self.changes.iter().enumerate().rev() {
                if let Some((_, op)) = self.rollback.last().filter(|(i, _)| *i == index) {
                    if !protected.contains(Path::new(&change.to)) && run_rollback(op).is_ok() {
                        reverted[index] = true;
                    }
                    self.rollback.pop();
                }
                if !reverted[index] {
                    protected.extend(Path::new(&change.to).ancestors().map(Path::to_owned));
                }
            }
            self.changes = self.changes.into_iter().zip(reverted)
                .filter_map(|(change, undone)| (!undone).then_some(change))
                .collect();
            cancelled_result()
        } else if let Err(error) = status {
            err_msg_or_classified(error)
        } else {
            ok_paths(self.created)
        };
        if !result.ok {
            result.paths = self.changes.iter().map(|c| c.to.clone()).collect();
        }
        result.changes = self.changes;
        result
    }
}
