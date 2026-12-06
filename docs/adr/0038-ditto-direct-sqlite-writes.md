# Ditto 条目直写 SQLite，不经过系统剪贴板捕获

Ditto 扩展的「添加/更新」直接写入 Ditto 活跃 SQLite 库，而不是把文本放进系统剪贴板让 Ditto 捕获：后者只能追加，无法指定「禁止自动删除」属性、无法定位同一条目做幂等更新。写操作要求 Ditto 进程先关闭并在写前备份；Ditto 的「禁止自动删除」写 `Main.lDontAutoDelete` 为当前 Unix 秒（取消为 0），置顶是另一字段，不混用。

**Status**: accepted

## Considered Options

- 系统剪贴板捕获：零写库风险，但只能追加，属性与幂等都做不到。
- Ditto 运行时在线写库：省去关进程，但可能 `SQLITE_BUSY`、被内存缓存覆盖、UI 不刷新。
- 关闭 Ditto 后直写并备份：牺牲一次重启，换来属性可控与幂等可定位，故采用。
