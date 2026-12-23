# AFM 托管产物 Feed 运维 Runbook（本机 dogfood → 线上发布）

> 配套决策见 `docs/adr/0022-afm-integrator-in-tree-backend-build.md`（AFM 作为集成方、自有 feed）。本文只讲**运维动作**：怎么构建、怎么发布、怎么切线上、怎么 bump、升级/检查何时触发、出问题怎么查。

## 0. 一句话拓扑

feed 是 **AFM 自有发布通道**（不是第三方 GitHub release）。一份 `manifest.json` 同时描述两个面：

- `entries[]` —— 每个托管后端的**产物**（如 `awam-tool-manager.exe`）。managed 拉起时按需下载。
- `packs[]` —— 可安装的 **Feature Pack 安装包**（zip：`pack.json` + UI 资源）。扩展页一键安装。

AFM 客户端只认**一个 `manifestUrl`**。本机→线上切换 = 只改客户端 `managed-dependency-feed.json` 的 URL 与 allow-host，**代码与产物格式不变**。

## 1. 文件与字段速查

**客户端配置** `{app_config}/managed-dependency-feed.json`（Windows 下 `{app_data}` 与 `{app_config}` 同为 `C:\Users\<u>\AppData\Roaming\com.a-file-manager.app\`）：

```json
{
  "manifestUrl": "http://127.0.0.1:8078/manifest.json",
  "allowHosts": ["127.0.0.1"]
}
```

**feed 目录布局**（被某个 http 服务喂出，本地 dogfood 用 `python -m http.server 8078`）：

```
afm-feed/
├─ manifest.json
├─ artifacts/awam-tool-manager.exe      ← entries.assetUrl 指向这里
└─ packs/awam.tool-runtime.zip          ← packs.installUrl 指向这里
```

**manifest schema**（与 `store.rs::StoreManifest` 对齐，`schema` 固定为 `1`）：

```json
{
  "schema": 1,
  "entries": [
    {
      "packId": "awam.tool-runtime",
      "artifactVersion": "0.1.0",
      "assetUrl": "http://127.0.0.1:8078/artifacts/awam-tool-manager.exe",
      "sha256": "<64位十六进制>",
      "fileName": "awam-tool-manager.exe",
      "baseUrl": "http://127.0.0.1:18778",
      "platform": "windows-x86_64"
    }
  ],
  "packs": [
    {
      "packId": "awam.tool-runtime",
      "name": "工具管理运行时",
      "version": "0.1.0",
      "installUrl": "http://127.0.0.1:8078/packs/awam.tool-runtime.zip",
      "sha256": "<64位十六进制>"
    }
  ]
}
```

字段含义与坑：

| 字段 | 作用 | 注意 |
|---|---|---|
| `entries[].sha256` | **版本权威**：AFM 用它比对盘上产物、判断是否"有可用升级" | 变了 = 有新产物；务必与真正上传的文件一致 |
| `entries[].artifactVersion` | 展示/记录用版本 | 建议随 sha 一起 bump |
| `entries[].baseUrl` | managed 拉起后 AFM 探活/附着的地址 | **必须等于实例实际监听端口**（tool-manager 现为 `18778`），否则连不上 |
| `entries[].fileName` | 落盘名（缺省从 assetUrl 末段推断） | onefile 名 = spawn 的 exe 名 |
| `entries[].platform` | 产物面向的宿主 `<os>-<arch>`（如 `macos-aarch64`、`macos-x86_64`、`windows-x86_64`） | **可缺省**（旧单平台 feed 兼容）。同一 pack 一旦有条目带此字段，客户端就只按当前宿主精确匹配，匹配不到 = 降级 config-mode，绝不误下别平台二进制 |
| `packs[].installUrl/sha256` | 一键安装的 zip 来源与摘要 | zip 根须含 `pack.json` |

**allow-list 不变量（安全关键，勿破）**：`manifestUrl`、每个 `assetUrl`、每个 `installUrl` 的主机都必须在 `allowHosts` 内（精确主机或点分子域）。**不在 → AFM 绝不发起该下载**，直接报错。切线上时这三类 URL 的域都要加进 `allowHosts`。

## 2. 构建期动作（发布机 / 本地 dogfood）

统一用 `scripts/build_pack_feed.py`，五个子命令：

```bash
# (1) 冻结某依赖仓源码 → 单文件 onefile 产物 + 写 manifest.entries（合并、保留 packs 段）
python scripts/build_pack_feed.py build \
  --pack-id awam.tool-runtime --name awam-tool-manager \
  --src "G:/Projects/19AI/skills/awam-tool-manager" \
  --entry src/server.py --version 0.1.0 \
  --out "<feed 目录>" --base-feed-url http://127.0.0.1:8078 \
  --base-probe-url http://127.0.0.1:18778

# (2) 把成形 pack 目录打成安装包 zip + 写 manifest.packs（合并、保留 entries）
python scripts/build_pack_feed.py pack-dir \
  --pack-id awam.tool-runtime --name "工具管理运行时" --version 0.1.0 \
  --src "packs/tool-runtime" --out "<feed 目录>" --base-feed-url http://127.0.0.1:8078

# (3) 生成客户端 feed 配置（指向某 feed 源）
python scripts/build_pack_feed.py emit-feed-config \
  --out "<feed 目录>" --app-config-dir "<AFM app_config_dir>" \
  --base-feed-url http://127.0.0.1:8078 --allow-host 127.0.0.1

# (4) 一条命令跑完 dogfood：打包本机三个 pack → 写客户端配置 → 起 feed（Ctrl+C 停止）
python scripts/build_pack_feed.py local-feed
#   等价于 pack-dir × 3 + emit-feed-config + 静态服务，产物落 .afm-local-feed/（gitignore）

# (5) 一条命令产出**可上传**的 feed：三个 pack 从 upstream 源码并包 → 打 zip → 写 manifest
python scripts/build_pack_feed.py publish-feed \
  --out dist/afm-feed \
  --base-feed-url "https://api.awam.wang/updates/a-file-manager/url?key=releases/a-file-manager/feed" \
  --url-layout subdir --with-deps
#   与 local-feed 的差别：缺 ui/ 或 upstream 源码直接失败（线上发个不完整的包比打包失败糟）；
#   knowledge 没有 requirements.txt → 纯 stdlib，自动跳过安装。
#   --with-deps 用 uv pip install --target 把依赖装进 packs/<id>/deps（随 zip 走，装完不联网）。
#   解释器默认 uv 管理的 Python 3.12（AFM 共享运行时 ABI）；构建机是 3.14 时必须显式传
#   --deps-python <python3.12 路径>，否则 pydantic_core 的 cp314 .pyd 会让 sidecar 启动即崩。
#   运行期按 ADR 0044 匹配：目标机有 3.12 则离线用随包 deps；只有更新的 Python 且包内有
#   requirements 则本机建 venv；Python 不满足 engines.python 则拒绝启动。
```

要点：

- **`build` 会带 `--add-data "<src>/data;data"`** —— 这是托管实例 `list_tools` 不致空的关键（server.py 在 frozen 下从 `_MEIPASS/data` 读声明）。换其它 Python 后端同理需带各自的 data。
- **包式后端**（file-gateway / knowledge）入口在 `src/<pkg>/__main__.py`，用 `--paths src --collect <pkg>` 让 PyInstaller 跟随包并随包分发 `config/*.json`（knowledge 即此法，数据在包目录内、不走 `src/data`）；file-gateway 另需 `--add-data` 带 `filesystems.html`。canonical 三后端调用见 `release.yml` 的 `build-pack-feed`。
- **每个 OS 单独 build**：PyInstaller 冻结不可跨平台。Win 产物只能在 Win 上产；macOS 的 aarch64 / x86_64 各在对应架构 runner 上产（详见 §2.5）。
- `--base-probe-url` 写进 entry 的 `baseUrl`，要与该后端实际监听端口一致（tool-manager = 18778；改端口要三处同步：后端 `DEFAULT_PORT`、feed `baseUrl`、AFM 默认）。

### 2.1 本地端到端验证安装链

两层验证，都不依赖线上发布通道：

- **自动**：`cargo test --lib extension_host::feed_e2e`。测试在本机随机端口起一个真 HTTP
  server 喂 `manifest.json` + zip，走真的 `ureq` 下载、真 SHA-256 校验、真解压落盘、真默认启用、
  真贡献聚合，最后再装一次确认它是 update；另一条用例把摘要改错，确认拒绝且不留文件。
- **手动**：`python scripts/build_pack_feed.py local-feed` → 打开 扩展 → 商店 → 点「安装」。
  装完那一行的状态应是「已启用」，分区入口直接可点开。

两个前提决定你看到多少：

1. `packs/<id>/ui/index.html` 必须已构建（`npm run build:pack-ui`）。缺页面时 `local-feed`
   直接报错——发一个点开空白的包比打包失败糟糕。
2. `packs/<id>/src/` 是 `pack-src` 从上游仓库并进来的（gitignore）。缺它时 `local-feed` 只警告：
   安装 / 启用 / 页面注入照样能验，**后台服务不会启动**。要连服务，先跑 `pack-src`
   （必要时 `--with-deps` 预装依赖，否则首次启用会现去 pip）。

> `npm run package:feature-packs` 只把 `packs/<id>` 的现有内容 zip 起来，**不会**从上游刷新
> `src/`——它读到的是上一次 `pack-src` 留下的副本。要保证安装包里是最新后端代码，先跑
> `publish-feed` / `pack-src` 再打包；`ui/` 同理，先 `npm run build:pack-ui`。

## 2.5 Mac 版本打包（Feature Pack 的 sidecar 产物）

Feature Pack 的安装包 zip（`npm run package:feature-packs` → `dist/release/*_feature-pack-*.zip`）**本身平台无关**——里面只有 `pack.json` + UI 资源 + 空的 `sidecar/` 占位，不需要为 Mac 单独打。Mac 适配的全部工作在 **feed 的 sidecar 产物**：

**关键机制**：`build_pack_feed.py build` 给每条 entry 写 `platform: <os>-<arch>`（省略时按构建宿主自动派生，`arm64 → aarch64`、`AMD64 → x86_64` 对齐 Rust 常量）；manifest 按 `(packId, platform)` 去重合并，因此三份产物可共存于一份 feed。客户端 `platform::artifact_platform_key()` 精确选本平台的条目——**macOS 只会下载 `macos-*`，绝不碰 Windows `.exe`**；某平台无条目时该 pack 降级为 config-mode（不阻断启用）。

**发布步骤**（每个架构在对应本机上 build，产物上传同一个 feed 目录）：

```bash
# ① Apple Silicon runner
python scripts/build_pack_feed.py build --pack-id awam.tool-runtime \
  --name awam-tool-manager --src <src> --entry src/server.py \
  --version 0.1.0 --out <shared-feed> --base-feed-url <base> \
  --platform macos-aarch64
# ② Intel runner（同一 --out 目录；manifest 自动追加，不覆盖 ①）
python scripts/build_pack_feed.py build ... --platform macos-x86_64
# ③ Windows runner（可选，同一 feed 共存）
python scripts/build_pack_feed.py build ... --platform windows-x86_64
# ④ pack zip 只需打一次（平台无关），三端共用
python scripts/build_pack_feed.py pack-dir --pack-id awam.tool-runtime \
  --name "工具管理运行时" --version 0.1.0 --src packs/tool-runtime \
  --out <shared-feed> --base-feed-url <base>
```

最终 `manifest.json` 的 `entries` 应有同一 `packId` 的 2~3 条、各自 `platform` 不同（`fileName` 分别是 `awam-tool-manager`（Mac，无扩展名）、`awam-tool-manager-x64`、`awam-tool-manager.exe`）。产物落盘时经 `platform::make_executable()` 加 Unix 执行位（Windows no-op），无需手动 `chmod`。

> macOS 上的 onefile 在 Mac runner 构建时由 `build_pack_feed.py` 自动做 **ad-hoc 签名**（与 AFM 主程序零证书回退同一策略），**暂不做 Developer ID / 公证**。AFM 自身下载落盘的 sidecar 不带 quarantine，可正常拉起；用户若从 Release 手动下载产物，浏览器会加 quarantine，Gatekeeper 拦截时用 `xattr -d com.apple.quarantine <产物>` 放行，或在「系统设置 → 隐私与安全性 → 仍要打开」，也可 Finder 右键 →「打开」。临时使用方式与 AFM 主程序一致。

## 3. 接线上 feed（dogfood → 生产）

### 当前线上通道（2026-12-04 落地）

| 项 | 值 |
|---|---|
| 对象位置 | `oss://awam-software/releases/a-file-manager/feed/`（`manifest.json` + `packs/*.zip`）|
| `manifestUrl` | `https://api.awam.wang/updates/a-file-manager/url?key=releases/a-file-manager/feed/manifest.json` |
| `allowHosts` | `["api.awam.wang"]` |

**这里没有把源锁死**：主源 / 回落源的切换接缝原样保留——改 `managed-dependency-feed.json` 的
`manifestUrl`、`fallbackManifestUrl`、`allowHosts` 就能在 GitHub Release、OSS、自建 http 之间换主源，
客户端零代码改动（`fetch_manifest` 本来就是一源失败改拉另一源）。本轮选 OSS 只是因为它此刻快，
GitHub 那条路仍然可用，海外场景反而更顺。

> **dev 构建免手改配置**（2026-12-09）：`tauri dev` / debug 构建的扩展 → Packs 分区自带 feed 源
> 切换器（`health_get.devBuild` 门控，release 永不显示）——「切到本地 Feed」写
> `http://127.0.0.1:8078/manifest.json` + allow `127.0.0.1`，「切到线上 Feed」写回上表的线上
> URL + allow `api.awam.wang`。预设与权威常量由 `scripts/check-extension-feed-source.mjs` 钉住。
> 手改 `managed-dependency-feed.json` 的老路径依旧有效，切换器只是省掉这步。
>
> **dev 构建免开终端起本地 feed**（2026-12-10）：同分区还有「启动/停止本地 Feed 服务」
> 按钮——应用内直接把 `<repo>/.afm-local-feed` 静态服务到 `127.0.0.1:8078`
> （`dev_feed_server_start/stop/status`，只绑回环、`cfg!(debug_assertions)` 门控），不用再
> 另开终端跑 `python -m http.server 8078`。前置：`.afm-local-feed` 已有 manifest.json
> （缺了 start 会报错并提示先跑 `python scripts/build_pack_feed.py local-feed --no-serve`）。
> 端口已被外部进程占用（比如你手动起的 http.server）时按钮显示「运行中（外部进程）」，
> stop 不动外部进程；服务读盘是每次请求现读，feed 重建后无需重启。

**为什么是 `?key=` 签名路由，不是直链**：桶是私有的，直链匿名读会被桶策略拒（实测
`AccessDenied`，对象级 `public-read` 也不生效）；而签名直链 300 秒就过期，写进 manifest 等于
发一份立刻烂掉的清单。`/updates/{id}/url` 每次请求现签一条 302，所以 manifest 里只放稳定路由。
客户端侧 ureq 跟随 302 落到 OSS，`allowHosts` 只校验初始主机。

**0) 源码必须是你要发的那一份。** `publish-feed` 读的是 `upstream/<repo>` 的**工作树**，
既不 fetch 也不 pull——不先对齐就会把落后远程的代码发上线（2026-12-04 踩过：knowledge
落后 2 个提交，缺了 `km_config.py` 的 sync 排除修复）。脚本现在逐仓校验，任一不满足即退出：

```bash
git submodule update --init --recursive
git submodule foreach 'git fetch --quiet origin && git status -sb | head -1'
# 落后 → git -C upstream/<repo> merge --ff-only origin/<branch>
# 有改动 / 未推送提交 → 先提交并推送；确要发未入库的源码再加 --allow-dirty / --allow-stale / --allow-unpushed
```

校验行形如 `[src] knowledge: a6f66a6 main @ origin/main dirty=0 behind=0 ahead=0`；
脏工作树 / 落后远程 / 有未推送提交，三类问题任一命中直接退出。三包实际用的提交记在
`dist/afm-feed/.feed-src.json`（本地留档，不上传）。

**发一次新版本（一键脚本）**：

```bash
# 构建页面 → publish-feed 产包 → OSS 直传（先 packs 后 manifest）→ 线上校验
# 环境变量：OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET / OSS_BUCKET / OSS_ENDPOINT
#   写在仓库根 .env.local（gitignored，已被 *.local 忽略，模板见仓库根 .env.example）即可：
#   publish:feed 与 publish:oss 都会自动补齐缺失项，不覆盖进程里已 export 的同名变量；
#   也可手工 export。AFM 扩展/应用发布共用这份配置。
#   模板：cp .env.example .env.local，填四个 OSS_* 值（bucket/endpoint 已给默认 awam-software /
#   oss-cn-hangzhou.aliyuncs.com，AK/SK 与 download-api、release.yml 的 secrets 同组）。
npm run publish:feed

# 发新内容前先升 packs/<id>/pack.json 的 version：客户端按「已装版本 !== feed 版本」判更新，
# 内容（sha256）变了版本没升会打印 ⚠️ 警告（不阻塞上传，但已装同版本的用户看不到更新）。
# 升级共享 Python 时主程序与扩展必须同时改 `scripts/python-runtime-pin.json` 并跑
# `node scripts/check-python-runtime-match.mjs`，再重建随包 deps 后发布。

# 常用变体
npm run publish:feed -- --dry-run          # 只构建 + 打印上传计划，不联网
npm run publish:feed -- --skip-build       # 复用 dist/afm-feed 已有产物，只上传 + 校验
npm run publish:feed -- --skip-build-ui    # 页面已构建，跳过 build:pack-ui
npm run publish:feed -- --help             # 全部选项
```

脚本 `scripts/publish-online-feed.mjs` 把下面手工步骤收敛成一条命令：线上 URL / OSS
前缀 / 期望 pack 清单从 `scripts/online-feed-config.mjs` 的 `ONLINE_FEED` 单源推导；
OSS 上传复用 `scripts/publish-oss-release.mjs` 的 V1 签名（不依赖 ossutil），重复发布
时远端已一致的对象自动跳过；**manifest 最后传**，任一步失败都不会把线上清单指向未到位
的包；上传后跑 `check-online-feed` 校验结构并核对线上 sha256 与本次产物一致。
`--packs <a,b>` 只发部分包时必须加 `--allow-partial`（默认拒绝：否则会把没列出的包
从线上清单里删掉）；来源逃生舱 `--allow-dirty/--allow-stale/--allow-unpushed` 原样透传。

<details>
<summary>等价的手工步骤（无脚本 / 排查时）</summary>

```bash
# 1) 产包（页面 + upstream 源码 + 随包依赖）
npm run build:pack-ui
python scripts/build_pack_feed.py publish-feed --out dist/afm-feed \
  --base-feed-url "https://api.awam.wang/updates/a-file-manager/url?key=releases/a-file-manager/feed" \
  --url-layout subdir --with-deps

# 2) 先传 zip、再传 manifest（反过来会有一小段「清单已更新但包还没到」）
ossutil cp -r dist/afm-feed/packs oss://awam-software/releases/a-file-manager/feed/packs --force
ossutil cp dist/afm-feed/manifest.json oss://awam-software/releases/a-file-manager/feed/manifest.json --force

# 3) 验证：manifest 能 302、包能下完、摘要对得上
npm run test:online-feed
curl -sSL -o /dev/null -w "%{http_code} %{time_total}s\n" \
  "https://api.awam.wang/updates/a-file-manager/url?key=releases/a-file-manager/feed/manifest.json"
curl -sSL -o /tmp/p.zip -w "%{http_code} %{size_download}B %{speed_download}B/s\n" \
  "https://api.awam.wang/updates/a-file-manager/url?key=releases/a-file-manager/feed/packs/awam.tool-runtime.zip"
sha256sum /tmp/p.zip   # 与 manifest 里 packs[].sha256 比
```

</details>

**为什么不走 GitHub Release**：2026-12-04 本机实测，GitHub Release 与 `dl.awam.wang`（回源
GitHub）都是 **22–25 KB/s**，18 MB 的 tool-runtime 包要 12 分钟、curl 直接超时；同一时刻 OSS
签名链路 **10–11 MB/s**（1.5 秒）。GitHub 那条路对海外成立、对国内不可用，因此主源放 OSS。
仓库里另有一份 `feed-latest` pre-release（同日创建）仅作离线备份，其 manifest 指向 GitHub
自身，**不要当线上源**。

### 换任意托管（通用接缝）

1. 把 `artifacts/*`、`packs/*.zip`、`manifest.json` 上传到某个可访问位置（对象存储 / 自建 http）。
2. 改客户端 `managed-dependency-feed.json`：`manifestUrl` 指过去，`allowHosts` 加上该域
   （manifest 与 asset/install 同域即可；若中间还有签名路由/重定向，只列初始主机）。
3. AFM 无需改代码：feed 拉取 / 下载 / SHA 校验 / 落盘 / spawn / 升级全走既有接缝。

### CI 发布链（多平台 onefile，历史通道）

4. **CI 已接（P2-5 → 三平台；2026-11-24 改为发布阻塞项）**：打 tag 时 `release.yml` 跑三段 job：
   - `build-pack-feed`（matrix：`windows-latest` / `macos-latest`(arm64)）：`checkout` 带 `submodules: recursive` → 按各仓 lockfile 从 `upstream/awam-*` 源码产 onefile → 每平台各写一份**局部** manifest（`--platform <key>`，`--url-layout flat`），整目录作为 Actions artifact `afm-feed-<platform>` 交接。pack zip 平台无关，只在 Windows slice 打一次。
   - `build-pack-feed-intel`（`macos-15-intel`，GitHub 托管公开 runner，非自建）：与前者同构，仅 `name_suffix="-x64"` 与 venv 解释器路径不同。默认启用，不再需要 dispatch 勾选。
   - `merge-pack-feed`（ubuntu）：下载全部 slice → `build_pack_feed.py merge-feed` 合成**唯一** `manifest.json`（entries 按 `(packId, platform)` 合并；同名产物摘要不同直接报错）→ 统一上传 Release（主源）→ 配了 `OSS_*` secrets 再镜像对象存储（回落源），未配跳过。

   Mac x64 的 `--name` 必须带 `-x64` 后缀：`awam-tool-manager-x64` / `awam-resource-gateway-x64`，否则与 Apple Silicon 的无扩展名同名产物在扁平 Release 资产里互相覆盖。三平台任一构建失败即跳过 merge、`finalize` 保留 draft——**不再**用 `continue-on-error` / `always()` 容错发布缺平台的 manifest（那会让 Mac 装到只有清单、起不了后端的空壳 pack）。`finalize` 同时检查 build / intel / merge 三段结果。客户端按宿主精确选条目，不必按 OS 拆 manifestUrl。整链以一次真实 release 运行为准。

   **2026-11-24 可行性实测**：在 Intel Mac（macOS 15.8.3 / x86_64 / Python 3.12）用 `release.yml` 同款 lockfile + PyInstaller 命令，三个后端全部冻成 x86_64 Mach-O onefile（约 27 MB/个），`codesign -dv` 均为 `Signature=adhoc`，manifest 写入三条 `platform: macos-x86_64`。此前 CI 注释声称的"pywin32 无 marker 阻断 Mac"已不成立——锁文件现为 `pywin32==312 ; sys_platform == 'win32'`，macOS 解析正确跳过。门禁 `npm run test:mac-pack-release` 钉住三平台矩阵与"失败即阻断"。

### 可切换 runner 与 feed-only 补包（2026-12-23）

GitHub 共享 arm64 macOS 池（M1，`macos-latest` / `macos-15` / `macos-26` 同一档）在高峰期会把排队超 15 分钟的作业以 `not acquired by Runner` 取消；2026-12-22 的 v0.6.0 就是除 `build-pack-feed (macos-latest, macos-aarch64)` 外全部成功，导致 `merge-pack-feed` 跳过、`finalize` 留 draft。PyInstaller 不能跨平台冻结，Intel Mac / Linux / Windows 都产不出 `macos-aarch64` sidecar，所以只能换 arm64 宿主，不能换架构。

- **runner 切换**（无需改 workflow、无需挪 tag）：仓库 Variables 设 `FEED_MAC_ARM_RUNNER`（默认 `macos-latest`）/ `FEED_MAC_INTEL_RUNNER`（默认 `macos-15-intel`）；或在 Actions → Release → Run workflow 用 `arm_runner` / `intel_runner` 临时覆盖。`self-hosted-arm64` → 标签 `afm-macos-arm64`，`self-hosted-intel` → `afm-macos-intel`。白名单钉在 `scripts/runner-switch.mjs`，禁止把 arm64 作业派给 Intel runner。
- **feed-only 补包**：dispatch 选 `mode=feed-only` + 目标 `version`（如 `0.6.0`），只跑 feed 三段 job（重建 windows / macos-x86_64 / macos-aarch64 slice → merge → 线上 feed 校验）与 `finalize`，跳过全部 app 打包 / tap / scoop / winget / 渠道同步；`finalize` 在 undraft 前用 `scripts/draft-release-assets.mjs` 校验草稿 Release 的 17 个规范安装包资产齐全，才允许正式发布。
- **自建 runner 适配**：Apple Silicon Mac 装 actions runner 并打标签 `afm-macos-arm64` 可接 arm64 feed；Intel Mac（含本机 MacBookPro15,1）打 `afm-macos-intel` 只能接 `build-pack-feed-intel`，不能顶 arm64。Release 仅由 tag push / dispatch 触发，无 fork PR 执行自托管代码的风险。
- 门禁：`npm run test:runner-switch`（纯解析单测 + release.yml 接线断言），已随 `npm test` 自动运行。

## 3.1 源码来源（submodule）

AFM 通过 `upstream/` 下的 git submodule 锁定三个后端源码（`awam-file`@`056e020`、`awam-tool-manager`@`adcc1e2`、`awam-knowledge`@`91a6bcc`，均 `github.com/awamwang/*`）。

- 克隆 AFM 后初始化：`git submodule update --init --recursive`。
- in-tree 构建直接用锁定源码，CI 与本地一致：`build_pack_feed.py build --src upstream/awam-tool-manager --entry src/server.py …`。
- 升级某后端：在该仓提交并 push → AFM `git submodule update --remote upstream/<name>` → 提交新 gitlink（provenance 记录在 AFM 历史）。
- 本地 dogfood 也可 `--src` 指你自己的工作副本路径，submodule 是"来源固定"的权威，不强制。

## 3.5 下载回落链（GitHub 主源 → 对象存储镜像）

发布是**一条链、两个源**：优先 GitHub Release（AFM 自有 release 资产），主源不可达 / 传输失败 / 摘要不符时**自动回落对象存储镜像**。具体 OSS bucket / endpoint 配置后续接，但接缝已就位：

- 客户端 `managed-dependency-feed.json` 填 `fallbackManifestUrl`（OSS 上的同一 manifest.json），并把 OSS 主机加进 `allowHosts`。
- manifest 的 `entries[].assetFallbackUrl` / `packs[].installFallbackUrl` 指 OSS 镜像同内容文件。
- **默认惰性**：不填上述回落字段 = 只走主源，行为不变。
- **allow-list 不变量对回落同样成立**：回落源主机不在 `allowHosts` 内 → 绝不 fetch 它。两路都失败时返回首个错误（供前端提示 / 启动静默跳过）。
- 构建期用 `build` / `pack-dir --fallback-base-url <OSS基址>`、`emit-feed-config --fallback-base-feed-url <OSS基址>` 自动写回落字段。

## 4. 版本 bump 标准流程（发一次新产物）

1. 依赖仓改源码 → 固定 tag / commit SHA（provenance）。
2. 目标 OS 上跑 `build` → 新 exe + 新 `sha256` 覆盖写 `manifest.entries[packId]`。
3. 若 UI / `pack.json` 也变 → 跑 `pack-dir` → 新 zip `sha256` 写 `manifest.packs[packId]`。
4. 上传 + 更新线上 `manifest.json`（或本地 feed 即时生效，`http.server` 直接读盘）。
5. **客户端无需重装/重启也可拿到提示**：用户点扩展页「检查更新」即检出 `available_version`；下次启动也会自动检查。

> sha 即真相：只要 `entries[].sha256` 与盘上产物不一致，AFM 就判定"有可用升级"。`artifactVersion` 只用于展示「当前 → 可用 vX」。

## 5. 运行期触发时机（答疑用）

| 时机 | 动作 | 是否下载 | 是否拉起/替换 |
|---|---|---|---|
| **AFM 启动** | 后台 `check_updates`（纯读刷标记）→ `reconcile`（attach_or_spawn 拉起/附着已启用托管 pack） | 缺产物才下 | 会（拉起/附着） |
| **启用 pack** | host 按 feed entry 切 Managed + 写 `base_url`/`declared_version`；前端随即 `ensure` → provision + spawn | 缺产物才下 | 会 |
| **点「检查更新」** | `managed_dependency_check_all_updates`：清单拉一次 + 哈希比对盘上产物，刷 `available_version` | **否** | **否**（纯读） |
| **点「升级」** | `managed_dependency_upgrade`：**停自启 pid → force_provision 重下校验替换 → 重新拉起 → 清 `available_version`** | 是 | 是（替换 + 重启） |

**非静默铁律**：除「升级」按钮外，任何路径都**不会**替换已落盘的产物。`ensure`/启动恢复检测到 sha 不符时只置 `available_version`、继续用旧产物服务。**不存在后台偷偷换二进制**。

**停旧是为了替换**：Windows 上运行中的 exe 无法被覆盖，所以升级先 `stop_self_spawned`（且只 kill AFM 自己启的 pid，Q8）再 `force_provision`。

## 6. 现状边界与遗留（运维须知的"还没自动化"的部分）

- feed 发布已由 CI 接管：`.github/workflows/release.yml` 的 `build-pack-feed` job 在 Windows runner 上从 `upstream/` submodule 源码 in-tree 产 **tool-runtime / file-gateway / knowledge** 三个 onefile 产物 + manifest + pack 安装包，作为 GitHub Release 主源上传（配齐 `OSS_*` secrets 时另镜像到对象存储作回落源）。
- 四个 pack 均已成形并进 feed：`awam.tool-runtime` / `awam.file-gateway` / `awam.knowledge` / `awam.ditto`。前三个是 onefile 后端；knowledge **非版本特例、与另两者同构**（`runtime: self` PyInstaller onefile、`--paths src --collect awam_knowledge` 随包分发 `config/*.json`、probe 端口 18790），不再"内置安装器"（ADR 0024）。包式后端的数据在包目录内、靠 `--collect` 携带；扁平 `server.py` 类（tool-runtime）才用 `--add-data "<src>/data;data"`。
- **ditto 是 in-place 扩展**（ADR 0038）：源码随 AFM 本仓库维护在 `packs/ditto/src`，无独立 upstream 子模块、纯 stdlib 无 onefile。`publish-feed` / `local-feed` 的 `--packs` 默认含 `ditto`，打包走 `pack_dir` 直接对成形目录出源 zip；CI 里只在 Windows slice 的 `pack-dir` 步骤出一次包（平台无关）。发布时若只想加 ditto、不动另三包，用 `publish-feed --packs ditto` 出单包 zip 与条目，再把条目并进线上现网 manifest（`merge_documents` 按 packId 去重），这样另三包的 sha/installUrl 原样保留、老用户不会收到虚假更新。
- `runtime: shared`（AFM 自带共享运行时）语义已决策但**产物仍全走 `runtime: self`（onefile 自带解释器）**；共享 env 安装/薄产物分发未落地。
- 遗留任务全清单见 [ADR 0022](./adr/0022-afm-integrator-in-tree-backend-build.md)「跨仓待办 / 落地记录」、[ADR 0037](./adr/0037-vscode-style-extension-host.md)「实现状态」以及 `upstream/awam-knowledge/docs/OPEN-ISSUES.md` 等各子仓遗留清单。

## 7. 排障速查

- **网关连不上 / 报 timeout 某地址**：① entry `baseUrl` 端口是否 == 实例实际端口（默认 tool-manager=18778 / file=18787 / knowledge=18790；**若该端口被非本服务占用，AFM 会自动顺延到邻近可绑端口并写回 record**，见下「端口被占」）；② 该 host 是否在 `allowHosts`；③ managed pack 的地址是**只读**的（来自 record.base_url），不在工具页改；config-mode 实例地址才在工具页填。
- **端口被占**：托管 spawn 前若目标端口探活不通且不可绑（被别的服务占），AFM 顺延到 `+1..+32` 内第一个可绑端口、写回 `record.base_url`、经 pack 的 `port_env`（`AWAM_HTTP_PORT`/`AWAM_GATEWAY_PORT`/`KM_SERVICE_PORT`）注入子进程，并把实际地址同步进 file/knowledge 客户端。所以 entry `baseUrl` 的端口只是**首选默认**，不必为偶发冲突去改后端或 feed；想复位回默认端口：扩展页对该 pack **禁用再启用**（启用从 feed entry 重读 base_url）。pack 未声明 `port_env` 则不回退（沿用其内置默认端口）。

- **工具列表空（托管）**：产物没带 `--add-data data` → 重 build。托管与源码 config-mode 应一致返回声明工具数。
- **点「升级」失败**：多为旧进程未停导致 exe 文件锁 → 看 `record.spawnedPid`，AFM 升级会先停它；若 pid 不属于 AFM（你手动起的）则停不掉，需先手动停那个进程。feed 主机不在 allow-list → 报 `not allow-listed`。
- **`available_version` 反复出现**：盘上产物 sha 与 entry 不符。要新版就点「升级」接受；不要就回退 manifest entry。AFM 不会自动消解这个标记。
- **feed 不可达**：启动检查静默跳过、不报错阻断；手动「检查更新」会如实报错。managed pack 仍用**已落盘的旧产物**继续服务（这正是非静默的容错）。

## 8. 安全不变量清单（改动时逐条守住）

1. allow-list 检查**先于任何网络请求**（manifest 与 asset/install 都查）。
2. 下载后**必须 SHA-256 校验**才原子落盘（`.tmp` + rename）。
3. **非静默替换**：仅手动「升级」可覆盖运行产物。
4. 停止权只作用 AFM 自启 pid（`record.spawned_pid`）；附着/外部实例绝不 kill。
5. 进程态唯一权威 = `ManagedDependencyRecord.spawned_pid`（无 `last_sidecar_pid` 残留）。
6. **产物按宿主平台精确匹配**：真正下载/落盘/探活的代码路径必须走 `find_entry_for_platform`，绝不按 packId 盲取——否则多平台 feed 下 macOS 会选中 Windows `.exe` 并当命令 spawn。`platform` 键只能由 `platform::artifact_platform_key()` 派生，业务模块不得硬编码。
