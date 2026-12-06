# Ditto 扩展（Ditto Extension）

把 AFM 持有的 Library Skill 路径写入本机 Ditto 剪贴板条目的扩展上下文；不接管 Ditto 自身的剪贴板捕获。多上下文索引见 [GLOSSARY-MAP.md](./GLOSSARY-MAP.md)。

## Language

**Ditto 剪贴板条目**：
Ditto 中一条可粘贴的剪贴板记录，可携带「禁止自动删除」等属性；本上下文只讨论由 Ditto 扩展写入的条目。
_Avoid_: 剪贴板历史、copy buffer、Skills 库条目

**禁止自动删除**：
Ditto 条目属性，阻止自动清理，但不阻止用户手动删除，也不等于置顶。
_Avoid_: 不可删除、锁定、置顶

**Skill 路径条目**：
由 Ditto 扩展写入 Ditto、内容为 AFM 中央仓库中一条 Library Skill 根目录路径的条目；其身份独立于路径文本，以便路径变化时仍能更新。
_Avoid_: SKILL.md 文件、Skill 部署副本

**Ditto 库备份**：
写库前由 Ditto 扩展生成的数据库副本，在扩展界面以默认折叠的列表展示，可单项或批量清除；清除范围仅限本扩展生成的备份。
_Avoid_: 数据库快照、系统还原点

**添加 / 更新（Ditto 扩展动作）**：
首次把 Skill 路径条目写入 Ditto 为「添加」；之后定位同一批扩展管理的条目并刷新为「更新」。两者是同一动作在不同状态下的表现，不是两条用户流程。
_Avoid_: 同步、导入、覆盖安装
