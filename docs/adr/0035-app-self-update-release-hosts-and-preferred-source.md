# 应用自更新：双 Release Host + 实测优选源

AFM 此前没有任何自更新能力：关于页只有一个指向 `releases/latest` 的外链，发版产物只有 GitHub Release 一处托管。本次决定给 AFM 本体加在线升级，并把"版本包放哪儿"一并定下来——因为升级能力一旦落地，Release Host 就从"给人点的下载页"变成了"程序每次启动都可能去取的依赖"，选错的代价从"点不动"升级成"升不了"。

一句话结论：**清单与包体分离，包体三 Release Host（GitHub + 阿里云 OSS + EdgeOne），客户端用实测优选源决定先取哪个；清单签名、包校验摘要；Windows 全自动，macOS 只提示。**

> 2026-12-01 修订：新增第三个 Release Host（EdgeOne，`dl.awam.wang`）。原结论写的是"双 Release Host"，正文 §2 已同步；清单 `sources[]` 由此从两条变三条（见 §"清单结构"）。

## 1. 形态：复用 NSIS 全量包，不做差分

自更新以现有 NSIS 安装包为单位整体替换，由 AFM 自己完成「取清单 → 选源 → 下载 → 校验 → 停 sidecar → 静默安装 → 拉起」。

不选 MSIX + App Installer：它要求包用**受信证书**签名（商店侧重签不算），等于要么上架 Microsoft Store、要么买证书，而它换来的唯一增量是"关掉应用也能升"。不选"只做检查 + 打开下载页"：那不叫软件内升级。不做差分/增量：安装包体量不值得为此承担双份产物与回滚复杂度。

Windows 固有不提权的前提已经成立——NSIS 用默认 `currentUser` 安装模式（`INSTALLMODE "currentUser"` + `RequestExecutionLevel user`），装到 `%LOCALAPPDATA%\Programs\A File Manager`，静默升级全程无 UAC。

**macOS 一期只做提示，不做应用内替换**：产物是 ad-hoc 签名（五个 `APPLE_*` secret 齐全才会真签名 + 公证），自动替换 `.app` 会立刻撞上 Gatekeeper 隔离。macOS 的升级路径仍是 Homebrew cask 与手动下载。

## 2. 托管：三个 Release Host，清单与包体分离

- **GitHub Releases**：海外主源，0 成本，随发版自动就有。
- **阿里云 OSS**（`awam-software` 桶，`releases/a-file-manager/{version}/`）：国内主源。包体保持私有，只经 `api.awam.wang` 的签名直链下发。
- **EdgeOne**（`dl.awam.wang`，2026-12-01 加）：以 CNAME 接入 EdgeOne，**回源 GitHub Release 且回源 HOST=github.com**，包体与 GitHub 逐字节一致，因此 `sha256` 天然同源、不需要单独上传；作用是给 GitHub 直连不稳的网络一条全球可用区的备用路径。

`dl.awam.wang` 这个域名**同时**出现在两个身份上：作为 Release Host 出现在清单 `sources[]`（`host: "edgeone"`），也作为站点上的**下载源**（`packaging/release-channels.json` 的 `downloadSources[]`）。两项身份指向同一回源，不代表"Release Host = 下载源"这条区分被取消（见 `docs/glossary-app-update.md`）——判据仍是"程序会不会直接去拉"。

因为回源就是 GitHub Release，**历史版本也可以回填 EdgeOne 条目**：`release-channels.json` 里已发布的 `0.4.0` 也补了 `edgeone` 下载源，URL 照样解析（镜像按 GitHub 的 release 路径回源），不构成对已发布产物的改写。

清单（update manifest）是新增物：由 **AFM 仓库**在发版时生成（只有它知道两个 flavor 的真实资产名与 SHA-256），同时挂两处——GitHub Release 资产 + OSS。

国内侧的清单**不**靠给 OSS 对象单开 `public-read`（私有桶的对象级 ACL 是否被桶策略禁掉不确定，且清单从此可公开枚举），而是走现有函数计算端点 `GET /updates/a-file-manager/latest.json`，读私有对象再吐出来。这与既有的 `GET /updates/{productId}/download`（302 到 OSS 签名直链 + 限流记次）一脉相承，不动桶的安全姿态。

之所以不把"择优"交给服务端 302：那会把"能不能升级"绑死在自家 API 上，而清单只是**候选源之一**，挂了不该致命。

## 3. 选源：实测优先，判据是"免费的够快就用免费的"

客户端拿两个清单地址，先试 GitHub（免费），**RTT ≤ ~1.2s 且 200** 就用它；超时或过慢才落 OSS。结果缓存 24h。这个判据同时满足两件事：海外用户天然落到 GitHub，国内用户天然落到 OSS；且有成本意识——能白嫖就不烧流量费。

清单地址仍只有**两处**（GitHub + `api.awam.wang` 端点），第三 Host 不进清单源。择优逻辑对**包体源**一视同仁（`choose_host`：GitHub 够快就 GitHub，否则取可达源里最快的一条），`download_plan` 把优选源排首位、其余按清单顺序回落；因此 EdgeOne 的定位是"GitHub/OSS 都不理想时的兜底"，不是新增一个必须探测的入口。

判据用**实测可达性**而不是用户地理位置标签：按 IP 归属猜"该用哪个源"猜不准（企业代理、跨境线路、移动网络都会失真），而"清单谁先回来"是真实可用的信号，不引入独立测速服务。

一期**不做**下载中途用 Range 续传切源：包下载失败或超时，整包换下一个源重来。中途切源的收益覆盖不了它的状态复杂度。

## 4. 实现：自研清单，向下兼容官方格式

清单是 Tauri 官方 `latest.json` 的**超集**——保留 `version` / `notes` / `pub_date` / `platforms.{target}.{signature,url}`，另加 `sources[]`（每个宿主一条：host、url、sha256、size）。将来若想退回官方 `tauri-plugin-updater`，清单不用重做。

不直接用官方插件的原因很具体：它的 `platforms."windows-x86_64".url` **只能放一个地址**，`endpoints` 数组是编译期静态顺序，做不到"按实测择优"——这正好和本决策的核心诉求冲突。而下载/校验/安装这三段本来就要自己接：出网已在 Rust 侧（`ureq`），多源回落 + SHA-256 校验的成熟模式在 `managed_dependency/store.rs` 的 `download_verify_url_with_fallback` 里已经有现成写法。

安装动作仍是"调 NSIS `/S`"——官方插件在 Windows 上也是这么干的。

## 5. 信任：清单必须签名，包用清单里的摘要

清单是这套机制唯一的致命面：谁能改清单，谁就能把用户导向任意可执行文件。若只靠"清单内写 SHA-256"，篡改者把摘要一起改掉，校验形同虚设。

因此：**清单用 minisign（Ed25519）签名**，私钥存 CI secret、公钥编译进 exe；**包用清单内的 SHA-256 校验**。清单被改 → 签名对不上 → 拒；包被换 → 摘要对不上 → 拒。用 minisign 而非自造格式，是因为它是 Tauri 生态的既有约定、工具链现成。

Authenticode 代码签名**保持现状（可选、默认不签）**，不并入本期。附带一个坏事变好事：用 `ureq` 写盘不会打 `Zone.Identifier`，所以静默安装不会触发 SmartScreen 拦阻——代价是首次手动下载的包仍然没有信誉累积。

## 6. 交互：静默检查，非模态提醒，确认后一次做完

- 启动后约 30s 静默检查一次，此后每 24h 一次；失败静默，不弹窗。
- 发现新版不打断：关于页出现徽标 + 托盘常驻的「Check for updates」项标题变成「Update to vX.Y.Z」，**不用模态框**。文件管理器是被高频开关的工具，弹窗的骚扰成本远高于"晚几天知道"。托盘项不重建（重建会让 shell 图标闪一下），只换标题——顺带成了"无论有没有新版，都能从托盘手动查一次"的入口。
- 设置里 `update.autoCheck`（默认开）+ 手动「检查更新」。

用户点「立即更新」后：**弹确认框逐条列出将被关闭的东西**（三个 sidecar：`awam-tool-manager` / `awam-resource-gateway` / `awam-knowledge`，以及 AFM 自身），确定后自动关停它们、释放单实例锁、静默安装、拉起新实例——不需要用户再去手动关窗口。

## 7. 边界与不做的

- **只管 AFM 本体**。Feature Pack 走 ExtensionHost 与自有 feed，托管依赖产物走 `managed_dependency_check_all_updates`（非静默升级，见 ADR 0022）；升级 AFM 不刷新已装 Pack 与 sidecar 的版本，反之亦然。
- **Flavor 不互相升级**：主线版与精简版是两个包、两个身份，各自单独更新；精简版不会因为升级被换成主线版（那属于换产品，见 ADR 0024）。
- **不区分安装来源**：Tauri NSIS 的直装与 winget/Scoop 装法写的是同一个卸载键，技术上分不出来，因此一律允许自更新，并在关于页如实说明"用包管理器装的建议用 `winget upgrade`"。

## Consequences

**必须一起改的**（否则升级"装上了但没生效"）：

- 装之前要**主动停掉三个 sidecar**。它们落在 `{app_data}/feature-packs/` 而非安装目录，应用退出时也不 kill；下次启动 `reconcile_managed_on_startup` 探到"健康"就**附着**而不是重启——不停就会升级后继续跑旧后端。
- 装之前要释放单实例锁（命名互斥量 `Local\com.a-file-manager.app.single`），装之后由安装器拉起新实例。**白名单不用扩**——查过生成出来的 `installer.nsi`：`/R` 执行的是 `nsis_tauri_utils::RunAsUser "$INSTDIR\AFM.exe" "$R0"`，`$R0` 取自 `/ARGS`，我们不传 `/ARGS`，所以拉起的是**裸 exe**（无参数），`launched_from_autostart` / `take_add_favorite_path` / `perf_baseline` 全不命中，`run()` 里那条"已有实例就退出"的分支自然不成立。
- Tauri NSIS 模板的 `CheckIfAppIsRunning`（`utils.nsh`）在**静默模式不弹框**：`IfSilent` 直接走 RestartManager 强杀占用 exe 的进程，只有强杀失败才 `Abort`。也就是说即使我们自己还没退干净（spawn 安装器后到 `app.exit(0)` 之间那 250ms），静默安装也会替我们收尾；但仍然坚持"先自己退"，因为让安装器强杀可能撞上 WebView2 子进程尚未释放文件。

**已知不可逆点**：

- **降级不可用**。`settings/migrate.rs` 拒收"设置文件版本高于程序"，滚回旧版等于设置读不出来。方案上接受这一点（不提供回滚），但需要一次升级前备份或至少明确告知。

**流水线**：

- AFM 仓库新增 `scripts/gen-update-manifest.mjs`（生成清单 + 签名）与 OSS 同步 job；`release.yml` 在 finalize 之前完成，任一失败保持 draft。
- `packaging/release-channels.json` 的 `oss` 通道**不由 CI 自动翻 `live`**：那份文件是「官网上给人点的下载入口」的事实源，一次误翻等于把一个未经核对的下载入口挂到产品页上。改为一次性人工确认——跑通一次真实发布、核对站点镜像入口能下到包，再改 `status` 并给当版补 `ossObjectKey`。自更新链路不依赖这个字段（客户端自己有清单），所以晚翻不影响升级可用。
- 一次性人工动作：生成 minisign 密钥对（私钥进 CI secret、公钥进仓库）、建 OSS 路径、部署一次 `download-api`（`--function-only`，别全量 `s deploy`，会冲掉 `api.awam.wang` 的证书配置）。**这三项已于 2026-11-30 完成**（密钥见附录；`download-api` 已部署并实测 `/updates/*` 各路由返回符合预期）。
- 仍待人工的一步：等**第一次真实发布**跑完，核对 `api.awam.wang/updates/a-file-manager/latest.json` 能取到已签名的清单，再做一次端到端升级（老版本客户端升到新版本、装完能自启），然后才考虑翻 `release-channels.json` 的 `oss` 通道。

**门禁**（按 ADR 0025）：

- Rust 单测覆盖：清单解析（含未知字段/缺 `sources[]` 的降级）、semver 比较与通道过滤、优选源决策（注入假探测结果）、多源降级顺序。
- 静态门禁 `scripts/check-app-update.mjs`：钉 `invoke("X")` ↔ `#[tauri::command] pub fn X` 名字对齐、i18n key 六语齐备、`update.autoCheck` 进 settings 默认值与迁移。接入 `npm test` 链。
- 真网测试保持 `#[ignore]`，不污染 `npm test`。

**考虑过但没选**：官方插件双端点（顺序静态，做不到择优）、MSIX + App Installer（需受信证书）、纯提示跳转下载页（不算软件内升级）、服务端 302 择优（把可用性绑死在自家 API）、Cloudflare R2（免费 10GB 零出网费，但国内边缘时常被墙/很慢，"国内友好"不合格）、Gitee Release（国内快但需维护镜像仓、容量受限，且制造第二处版本碎片，与 ADR 0032 的取向冲突）。

## 附：签名密钥的生成与轮换（2026-11-30 已执行）

不与 SSH 密钥复用——SSH 的 Ed25519 密钥是登录凭据、格式与用途都不同，拿来签发布清单会同时污染两套信任边界。专库专用：

```bash
# 1) 生成（minisign 0.12；空口令，protection = GitHub secret + 本地 gitignore 文件）
printf '\n\n' | minisign -G -p minisign.pub -s minisign.key

# 2) 公钥进仓库（编译进二进制，是唯一的信任锚）
#    → packaging/update-minisign.pub

# 3) 私钥存本地配置（gitignored），单行 base64
#    → awam-software/scripts/deploy.env 的 AFM_UPDATE_MINISIGN_KEY
base64 -w0 minisign.key

# 4) 上传 GitHub secret
gh secret set AFM_UPDATE_MINISIGN_KEY -R awamwang/a-file-manager --body "$(base64 -w0 minisign.key)"

# 5) 签名与自检
printf '\n' | minisign -S -s minisign.key -m latest.json -t "<version>"
minisign -V -p minisign.pub -m latest.json
```

当前密钥：key id `71809920D2DED0EC`，生成于 2026-11-30，已用一次「签名→验证」往返确认可用。

空口令不等于密码学上的弱点——私钥文件本身仍是加密结构，只是口令为空；真正的保护边界是 GitHub secret 的读取权限与本地 `deploy.env`（已被 `.gitignore:177` 忽略）。轮换时换 key id 即可：新公钥随新版本发布，旧版本客户端仍会用旧公钥验新清单而失败，因此**轮换必须伴随一次"用旧密钥签新清单"的过渡版本**，或接受旧客户端停更。

**OSS 凭据的临时状态**：`release.yml` 目前复用 `download-api` 的同一组 `OSS_ACCESS_KEY_ID/SECRET`（已上传到仓库 secret）。这组密钥的实际权限范围未在此确认——若它是账号级 AK，建议换成只对 `awam-software` 桶有 `PutObject` 权限的独立 RAM 用户，再替换 secret（不影响任何代码，只换值）。
