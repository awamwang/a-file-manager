<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# 壳图标与内容缩略图加载方案

面向 Navigator 图标/平铺等视图：条目数、行高、视口尺寸均可变。目标不是「尽快下完所有缩略图」，而是**当前可见区先稳住、可感知地变清晰，滚动时不被慢路径拖死**。

相关实现：`src/state/shellIcons.ts`、`shellIconThumbPolicy.ts`、`listVirtualWindow.ts`、`views/NavigatorView.vue`。约定见 [dev-performance-conventions.md](./dev-performance-conventions.md)；度量见 [perf-baseline.md](./perf-baseline.md)（S4）。

## 1. 体验目标

| 场景 | 期望 |
|------|------|
| 进入目录 | 第一屏目录与公共壳图标几乎立刻稳定 |
| 停在第一屏 | 图像/视频等内容缩略图按上→下补齐，补完后不再乱跳 |
| 快速甩动 | 只保证壳图标/占位；不排队高清内容缩略图 |
| 减速停稳 | 再对当前视口补内容缩略图 |
| 离开视口 | 取消排队与未完成 attempt，缓存可 soft 保留供回滚 |

## 2. 最优策略（结论）

行业共识（Dropbox Carousel、Glide 预取、web.dev 首屏 eager、Uppy/虚拟列表 cancel）收敛为六条：

1. **视口优先**：只对「可见 + 小 overscan」发请求；离开即 cancel。
2. **首屏急切**：真实高度量到前不发大窗内容缩略图；首屏不要当成「懒加载」拖到 layout 之后。
3. **分层优先级**：快共享（壳/类型图标）> 当前屏内容缩略图 > 滚动方向小预取 > 屏外可丢弃。
4. **速度门控**：甩动时挂起内容缩略图排队；停稳后再补（两档质量思想；本应用无小图档时用「占位 + 停稳再上缩略图」，**不做**壳图标→缩略图两阶段跳变）。
5. **稳定顺序**：优先窗整块上→下入队，同步不得 LIFO 打乱（避免扫描推进感）。
6. **有界缓存**：path/size LRU + soft 淘汰；回滚命中秒显。条目上限 `SHELL_ICON_MAX_ENTRIES`（8192）与字节上限 `SHELL_ICON_MAX_BYTES`（128MB）是**两道独立闸**；96px 缩略图单张实测 ~17KB，最早 512 条目会在 ~8.5MB 先触顶（约 3 屏即淘汰、回滚冷重请）；2026-12-01 条目提到 4096、字节 48MB；2026-12-03 照片目录实测 48MB 在一屏 ~160 张大图下即顶格引发淘汰 ping-pong（cache 474→52），字节提到 128MB、条目同步提到 8192（8192 × 17KB ≈ 139MB > 128MB，字节闸继续作为主控，~7490 条 96px 小图才触条目闸；照片单张 ~60KB 时字节闸在 ~2200 条触顶）。大图的内存封顶始终由字节闸保证，与条目数无关。
7. **磁盘持久缩略图缓存**（2026-12-03）：`resolve_icon` 在内存缓存未命中后、串行 COM 提取**之前**查盘（`cache_dir/thumbnails/{size}/{sha256(路径+size+源mtime)}.png`），命中即免掉 ~600ms/张 的 Shell 提取——应用重启、内存缓存轮换后的二次进入从「全量冷生成」变为毫秒级。源 mtime 参与 key，文件变更自动换 key，旧文件成为孤儿由容量剪枝回收。清理：总容量上限 512MB，启动时与写入超限后（原子去抖、后台线程）按缓存文件 mtime（≈入库时间，FIFO）删最旧至线下。设置面（高级段）：`power.thumbnailDiskCache` 开关（关闭同时清空持久文件，隐私逃生门；`settings_set` 里同步运行时标志，启动时由 `read_bool_setting_or` 应用）+ 容量统计/手动清理卡片（`shell_thumbnail_cache_stats` / `shell_thumbnail_cache_clear`）。仅持久化 ≥64px 的内容缩略图，小壳图标仍走内存 type-icon 缓存。
8. **视口固定（FIL-68）**：当前缩略图请求窗内的路径为「固定」条目，LRU / 字节预算淘汰时**最后**考虑（软标记未固定 > 未固定 LRU > 固定软标记 > 固定 LRU）。普通压力下可见缩略图绝不回落占位图；换目录/换尺寸（`clearShellIconQueue`）清空固定，下一次视口同步重新固定。
9. **编码前尺寸收口**：`encode_rgba_png_data_url(width, height, pixels, max_edge)` 内部先 `fit_rgba_within` 再编码。Shell 的 `SIIGBF_BIGGERSIZEOK` 会让视频/大图 handler 无视 `RESIZETOFIT` 回传原生分辨率帧（实测 720×1280 / 1280×720，PNG 编码后 **2.1–2.6 MB/张**），`file_icon` 兜底同病（实测 240×320）；原样编码会吃穿前端字节预算，并因 §2.8 的「固定条目最后淘汰」被击穿而挤掉**你正看着的那一屏**。clamp 落在编码器而非调用方，新调用点默认安全（回归锁 `encode_clamps_input_the_caller_forgot_to_fit`）。
10. **磁盘缓存操作禁占主线程**：`shell_thumbnail_cache_stats` / `shell_thumbnail_cache_clear` / `shell_thumbnail_cache_set_enabled` 与 `settings_set` 均为 async + `spawn_blocking`；启动 `setup` 里应用开关也投递到 blocking 线程。原因：同步 `#[tauri::command]` 跑在 IPC 主线程，而统计要逐文件 `metadata`、清理要全量删盘（实测 3187 文件 / 512 MB 顶满）——内联执行会冻结整个 WebView。注意 `set_enabled` **自身保持同步清空语义**（隐私逃生门契约，由 `disable_blocks_paths_and_clears_store` 钉死）：变异步的是**执行线程**，不是「关即已清完」这个语义。
11. **载荷格式按内容分流**（2026-12-08）：全不透明位图（照片、视频帧——tile 的绝大多数）编码为 **JPEG q82**；只要存在一个非 opaque 像素就保留 PNG，绝不把透明通道交给 JPEG 的黑色底。真实照片实测：96px PNG base64 20.4 KB vs JPEG 3.7 KB（**5.5×**），256px 115 KB vs 16 KB（**7.1×**），编码耗时 19.4 ms vs 0.3 ms。磁盘缓存文件名随格式（`{hash}.jpg|png`），`lookup` **按 JPEG 优先**、PNG 仍留在表内——否则升级后每个已填充目录都会冷重算，正是这层缓存要避免的代价；写新格式时删除同 key 的兄弟格式并回冲 `LIVE_BYTES`。回归锁：`opaque_tile_encodes_as_jpeg`、`one_semi_transparent_pixel_keeps_png`、`every_tile_is_a_renderable_data_url`、`video_frame_tile_is_two_orders_smaller_than_the_legacy_payload`、`jpeg_tile_persists_as_jpg_and_round_trips`、`legacy_png_tile_still_resolves_after_the_switch`、`jpeg_store_retires_the_legacy_png_sibling`。**不要**用合成噪声去断言「JPEG 必须小于 PNG」：高熵噪声上 JPEG 反而吃亏，该结论只能引真实照片的实测值（我曾据此写过一条断言，跑出来是红的）。
12. **外部写入的文件必须随源文件变化刷新缩略图**（2026-12-26）：外部程序拷贝视频时，目录监听会在写入中途先重列一次，此时缩略图提取失败会退回类型图标并被当作成功结果缓存；文件写完后若无失效，视口同步在 `iconByPath` 命中处短路，真正缩略图永远不再生成。四层一起保证可恢复：① 后端内存缓存键含源文件指纹（`size + mtime`），文件变化自然换键（`thumbnail_cache_key`）；② 磁盘缓存键加入文件长度并对升级前无长度的键只读兼容（`disk_key` / `legacy_disk_key`）；③ 兜底类型图标**不落盘**（只有真正提取到的缩略图才 `disk_cache::store`）；④ 前端 `changedListingPaths` 对比同目录重列前后的条目（新增 / 大小 / mtime / kind 变化），`invalidateShellIconPaths` 清掉这些路径全部尺寸的缓存、排队项、在途 attempt 与「无缩略图」负缓存，随后视口同步重新请求。切到别的目录不触发失效（软缓存回退仍秒显）。回归锁：`thumbnail_cache_key_rotates_when_source_file_changes`、`disk_key_rotates_when_source_length_changes`、`legacy_lengthless_key_tile_still_resolves`、`navigator-listing-cache-checks`、`shell-icons-state-checks`。

## 3. 架构

```
NavigatorView
  scroll / resize / listing watch
    → 滚动速度采样（甩动则挂起内容缩略图）
    → computeThumbRequestWindow（几何窗）
    → cancel 离开窗的路径
    → requestIconsFor（按策略打 preferThumbnail）
        → shellIcons.promotePriorityWindow / takeNextBatch
            → shell_icon_get_many（Rust：串行 COM；目录/非 thumb → type 缓存）
```

| 层 | 职责 |
|----|------|
| 几何请求窗 | **请求窗与取消窗分离**：请求用窄窗（可见行 + `THUMB_REQUEST_OVERSCAN_ROWS`=1）控住甩动期 IPC 量；cancel 用宽窗（+ `THUMB_REQUEST_CANCEL_OVERSCAN_ROWS`=3）。`h≤0` 时仅 `THUMB_REQUEST_FALLBACK_ROWS` 兜底 |
| 分组视图请求窗 | **窗跟分组视觉模型**（2026-11-27 真机 bug 修复）：分组网格用 `computeGridThumbRequestWindow`（行前缀高度上的行窗→虚拟项区间），分组纵向用 `computeVariableListVirtualWindow`；**不做组边界对齐**（渲染窗的整组挂载语义不进请求侧，防大组一次性放大成整组缩略图 IPC）。分组切换/折叠不动 `visibleEntries`，图标请求 watch 需单独监听 `navigatorGroupBy`/`collapsedGroupKeys` |
| 类型策略 | `entryWantsContentThumbnail`：仅图像/视频等走内容缩略图 |
| 队列 | 单队列；`preferThumbnail=false` 优先抽干（`BATCH_ICON`）；thumb 小批（`BATCH_THUMB`）便于 cancel |
| 后端 | `prefer_thumbnail && is_file` 才走 `IShellItemImageFactory`；否则壳图标 + `type:<ext>` 共享缓存 |

## 4. 优先级细则

### 4.1 快通道（`preferThumbnail: false`）

- 目录（`kind === "dir"`）
- 非媒体扩展名（文档、压缩包、无扩展名等）——通常只有**按扩展名共享的公共壳图标**
- 列表/详情等非图标视图（小尺寸壳图标）

### 4.2 慢通道（`preferThumbnail: true`）

- 图标视图下、策略判定为图像/视频等、且**允许内容缩略图**时（见门控）

### 4.3 门控

| 条件 | 行为 |
|------|------|
| `viewportHeight ≤ 0` | 只请求快通道；不排队内容缩略图 |
| 滚动速度 ≥ `CONTENT_THUMB_FLING_PX_PER_MS`（1.25 px/ms） | 挂起：从队列摘掉未开始的 content-thumb 项；本轮只请求快通道。**该阈值是内存安全阀**：调高会让常规滚动速度带内形成 IPC→解码分配洪峰，renderer 内存失控（2026-11-14 事故，详见 §7） |
| 普通慢速滚动（< 1.25 px/ms） | 照常加载 |
| 滚动停稳（`CONTENT_THUMB_SETTLE_MS`=140ms） | 恢复：对当前窗完整请求（含内容缩略图） |
| 路径离开**取消窗**（宽） | `cancelShellIconRequests`（FIL-33）。cancel 判定用宽窗而非窄请求窗：边缘行在请求窗上/下沿反复进出时不被 cancel/soft，否则会被字节预算淘汰→重进即冷重请，表现为「停在屏幕仍逐行反复重载」 |
| **冷生成期**（严格可见屏内容缩略图未结算，仅扁平图标/平铺视图） | 请求窗超扫收到 `THUMB_REQUEST_COLD_OVERSCAN_ROWS`（0）：只请求可见屏，把串行 COM 吞吐（前端 flushQueue 串行 + 后端批内串行 AIA-278）全留给可见行，消除「屏外超扫行抢管线→逐行扫描」；可见屏结算后恢复 `THUMB_REQUEST_OVERSCAN_ROWS`（1）做预取。「已结算」= 命中缓存 **或** 已被下方 G 负缓存判定无缩略图——否则一个永远取不到图的文件会把 cold 永久卡死、预取再也回不来。取消窗（宽）不受影响，warm 回滚保护不变 |
| 后端明确答「无内容缩略图」（结果有该项但 dataUrl 空） | **G 负缓存**：TTL（120s）内该 `size|path` 不再进请求窗。否则会每次视口同步（滚动中每帧）重新入队 + 重发 IPC，在**严格串行**的 flushQueue 里长期霸占名额，把可见行往后拖（表现为「停滞很久后突然出来一批」）。整批 IPC 异常 / 返回缺项属**瞬时**失败，故意不拉黑，下次同步照常重试；只作用于内容缩略图慢通道，快通道壳图标不受影响 |
| 分组视图（任意视图模式） | 请求/取消窗按分组渲染序（桶序 + 组头高度）计算，不用扁平排序序几何——否则桶序 ≠ 排序序时请求打到屏幕外（首屏不加载），组头累计高度让深滚映射超前（请求清零 + 全量 cancel） |
| 换目录 / 换图标尺寸 | `clearShellIconQueue` |

### 4.4 入队顺序

- `priority` 时用 `promotePriorityWindow`：**整窗按传入顺序置于队头**，禁止逐条 `unshift` 造成 LIFO。
- **H：扁平图标/平铺视图的传入顺序按「行距视口中心的距离」由内向外**（同距按行序、行内左→右，不拆散整行）。理由：串行管线（前端 flushQueue 一次一批在途 + `BATCH_THUMB=8`）遇个别慢文件会队头阻塞，自上而下时慢行之后的整段都空白；中心优先保证被堵住时先补齐的是用户正盯着的中间行。分组视图仍按渲染序（受 `check-list-virtual` 字面契约）。
- 图标视图请求列表内：快通道稳定排在内容缩略图之前（`Array.sort` 稳定，不破坏上面的中心序）。
- 主栏条目在前、副栏在后，合并一次 promote，避免后同步栏挤掉第一屏。
- 已在队列中的项不因重复同步反复挪位（避免「扫描推进」）。

## 5. 不确定量的处理

| 不确定 | 策略 |
|--------|------|
| 条目数 | 永不按全量 listing 请求；只跟几何窗走 |
| 行高/列数 | **动态实测优先**（见 5.1）；未测到才回退估算 |
| 窗口大小 | `h≤0` 小兜底行数 + 仅快通道；量到高度后再上内容缩略图 |
| 滚动 | 速度门控（阈值 1.25 px/ms，**内存安全阀不可调高**）+ 停稳补齐；离开 cancel |

### 5.1 动态几何发现（不预设一屏数目）

请求窗与 DOM 虚拟窗的行↔索引换算必须与 CSS 实际布局一致，否则窗口会随滚动
深度漂移，指向不可见条目（表现为「只加载一两行 / 加载区漂移 / 永远不满一屏」）。
估算 `floor(width/列宽)` 与 `repeat(auto-fill, minmax(...))`（含 column-gap、
padding、滚动条）存在系统性偏差，因此以实测为准：

- **列数** `measureGridColumns`：优先读 listRoot 的 computed
  `grid-template-columns`（Chromium 将 auto-fill 解析为真实像素轨道，天然含
  gap/padding/滚动条）；不可用时回退统计首行同 `offsetTop` 的格子数。
- **行高** `measureRowHeight`：实测首行 `offsetHeight`。
- **测量时机**：`ResizeObserver` 回调（尺寸/列数变化）+ 每次 rAF 视口同步
  （`refreshViewportIconRequests` 开头）+ 视图模式切换时先重置再测。
- **回退**：实测为 0（首帧、样式未就绪）时用 `estimateListColumns` /
  `resolveListRowHeightPx` 估算兜底，量到即切换。
- 估算公式保留的意义从「主路径」降级为「首帧兜底」；契约脚本仍断言其存在。

## 6. 明确不做

- 壳图标显示后再换成内容缩略图的两阶段绘制（避免跳变）。
- 用 IntersectionObserver 在图标格全量 DOM 上反复 disconnect/observe（FIL-50：会误 cancel 慢批）。
- 批内并行 Shell COM（破坏 SageThumbs 等 handler）。
- 内容缩略图与壳图标混用同一大 batch 且无 cancel 粒度。

## 7. 事故记录：fling 阈值调高导致内存失控（2026-11-14）

- **改动**：`CONTENT_THUMB_FLING_PX_PER_MS` 1.25 → 4.0，意图"对齐 Explorer 滚动中加载"。
- **结果**：1.25–4.0 px/ms 是滚轮/触摸板常规滚动速度带。阈值调高后，该速度带内每帧窗口推进的条目都真实走完 Rust COM 提取 → base64 过 IPC → `<img>` 解码全链路，形成每秒数十张的持续分配洪峰；GC 回收速度追不上分配速度，renderer 工作集以约 90MB/min 持续攀升，极端情况下瞬间吃满系统剩余内存（实测 9GB+）。回退到 1.25 后同一使用模式稳定在 ~570MB。
- **教训**：
  1. `CONTENT_THUMB_FLING_PX_PER_MS` 是内存安全阀而非体验参数——Explorer 走 OS 级缩略图缓存与独立进程，本应用在 renderer GC 堆内全链路解码，二者没有可比性。
  2. 滚动中的缩略图体验应靠「停稳后整窗补齐 + 窗口几何对得准」保证，而不是放开速度门控。
  3. 调整该阈值前必须先用 `mem-monitor` 采样脚本做 A/B 内存验证。

## 8. 验收标准

1. 进入含文件夹 + 视频的目录：文件夹图标先于视频缩略图稳定出现。
2. 多屏目录：第一屏内容缩略图不晚于第二屏；无自下而上「扫描推进」感。
3. 快速甩动：队列不以视频缩略图堆积；停稳后当前屏再补齐。
4. 滚出视口的项不再长期占用排队；滚回可命中缓存或重新排队。
5. 大目录滚动停止后，可见缩略图不回落成占位图，也不在占位/缩略图间反复震荡（FIL-68 视口固定）。
6. 静止停在任意一屏（含大目录末屏）时，屏幕上下边缘行不因贴近行边界而反复「重载」——由请求窗(窄)/取消窗(宽)分离保证，见 §4.3。
7. 深目录（>512 项、96px 档）连续滚动到第 4 屏后回滚，前几屏仍命中缓存秒显、不冷重请；`thumb_sync` 中 `cache` 触顶时 `kb` 应逼近 128MB 量级而非旧值的 48MB / 8.5MB（条目上限 8192 让字节闸成为主控）。照片/大图目录（单张 ~60KB+）一屏不再把预算顶格引发淘汰 ping-pong。
8. 冷首次生成（新目录、当前屏内容缩略图未结算）时 `thumb_sync` 出现 `cold=1`、请求窗等于严格可见屏（无上/下超扫行），串行补齐只服务可见行；当前屏结算后转 `cold=0` 恢复 1 行超扫预取——表现为可见区一次性补满，而非超扫行与可见行交错「扫描」。见 §4.3。
9. 目录内含取不到缩略图的文件（损坏 / 无 handler / 视频）时，该文件**不会**每次视口同步被反复重请：`shell_thumb_suspect` 不再持续刷屏，且 `cold` 不会因它永久停在 1。见 §4.3 G 负缓存。
10. 串行队列被慢文件堵住时，先补齐的是**视口中部行**而非最上行（H 中心优先）；不应出现「上面几行好了、中间整片空白等很久」。填充形态为中心向外扩张的带状，而非自上而下的扫描带。
11. 排序 / 重排 / 视图重挂载不引发缩略图风暴：几何失真帧（请求窗覆盖超过 `THUMB_REQUEST_WINDOW_MAX_ITEMS`=512 项）不请求、不扩窗、不 cancel；单帧 leaving 同时超过 64 与总量一半时跳过该帧 cancel（下一帧 retained 对齐后自然归零）。不得出现「退化窗 → 整目录 cancel+soft → 字节预算成批淘汰缓存 → 第一屏反复逐行重载」（2026-12-03 实测：win=0-2591 → cancelled=2321 → cache 474→52）。见 §4.3。
12. 契约脚本：`scripts/check-shell-icons.mjs`、`check-shell-icon-queue.mjs`、`check-thumb-request-plan.mjs`、`check-shell-icon-budget.mjs`、`check-list-virtual.mjs` 通过。
13. 外部程序向当前目录新增大视频并在写入中途触发重列：文件写完后自动重新生成缩略图，不停留在类型图标（`check-navigator-listing-cache.mjs` / `check-shell-icons.mjs` 钉住失效与换键逻辑）。

## 9. 参考

- [Dropbox Carousel：滚动速度与两档缩略图](https://dropbox.tech/mobile/building-carousel-part-iii-drawing-images-on-screen)
- [web.dev：首屏不要 lazy](https://web.dev/articles/browser-level-image-lazy-loading)
- [Glide RecyclerView 预取](https://bumptech.github.io/glide/int/recyclerview.html)
- Uppy：视口内生成缩略图，unmount 时 cancel
