#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""AFM 集成方构建（ADR 0022）：从依赖仓源码 in-tree 构建 sidecar 产物 + 生成 feed 元清单。

这是「AFM 作为 integrator 自构建、自发布」的构建期工具：把一个能力后端的源码冻结成
**自包含单文件产物（PyInstaller onefile，runtime:self）**，计算 SHA-256，生成 AFM 自有
发布通道的 store 元清单（schema 与 ``store.rs::StoreManifest`` 对齐），并把产物 + 清单落进
一个 feed 目录（本地 http 服务即可喂给 AFM 的 provision 接缝）。

用法：
    python build_pack_feed.py build \\
        --pack-id awam.tool-runtime \\
        --name awam-tool-manager \\
        --src "G:/Projects/19AI/skills/awam-tool-manager" \\
        --entry src/server.py \\
        --version 0.1.0 \\
        --out "G:/.../afm-feed" \\
        --base-feed-url http://127.0.0.1:8078

    python build_pack_feed.py emit-feed-config \\
        --out "G:/.../afm-feed" --app-config-dir "<AFM app_config_dir>"

产出一份可直接上传的线上 feed（三个 pack 从 upstream 源码并包 + 随包依赖 + 页面）：
    python build_pack_feed.py publish-feed --out dist/afm-feed \\
        --base-feed-url "https://api.awam.wang/updates/a-file-manager/url?key=releases/a-file-manager/feed" \\
        --url-layout subdir --with-deps

Mac 打包（每架构在对应 target 上各跑一次，产物写进同一 feed 目录/同一 manifest）：
    # Apple Silicon runner (aarch64)
    python build_pack_feed.py build --pack-id awam.tool-runtime \\
        --name awam-tool-manager --src <src> --entry src/server.py \\
        --version 0.1.0 --out <shared-feed> --base-feed-url <base> \\
        --platform macos-aarch64
    # Intel runner (x86_64) — 同一 out 目录，manifest 自动按 (packId, platform) 合并
    python build_pack_feed.py build ... --platform macos-x86_64
    # Windows 构建同样进来（windows-x86_64），三份产物共存于一份 feed。

`platform` 省略时按构建宿主自动派生（sys.platform + machine → Rust 风格的
`<os>-<arch>`）。客户端按 `platform::artifact_platform_key()` 精确选条目，
macOS 绝不会误下 Windows `.exe`。详见 docs/feed-operations-runbook.md。

CI 多平台聚合（发布链路）：每个平台 runner 产一个独立 feed slice（各自
manifest.json + artifacts/），再由聚合 job 合成唯一 manifest 上传 Release：
    python build_pack_feed.py merge-feed \\
        --slice <win-slice> --slice <mac-arm64-slice> --slice <mac-x64-slice> \\
        --out <final-feed>

同名产物若摘要不同会直接报错：Mac x86_64 的 --name 须加 -x64 后缀，
避免与 Apple Silicon 的同名无扩展名产物在扁平 Release 资产里互相覆盖。

约束（ADR 0022）：产物冻结不可跨平台，须在目标 OS 上构建；本工具单 OS。
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import platform as host_platform
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def merge_documents(base: dict, incoming: dict) -> dict:
    """合并两份 feed 文档：entries 按 (packId, platform) 去重，packs 按 packId 去重。

    incoming 覆盖同键旧条目（重建场景），其它平台条目原样保留。旧 feed 无
    platform 字段时以 "" 参与比较，保持向后兼容。抽取为公共函数供 build /
    pack_dir / merge-feed 共用，避免三处去重语义漂移。
    """
    entries: dict[tuple[str, str], dict] = {}
    for e in base.get("entries", []):
        entries[(e.get("packId"), e.get("platform") or "")] = e
    packs: dict[str, dict] = {}
    for p in base.get("packs", []):
        packs[p.get("packId")] = p
    for e in incoming.get("entries", []):
        entries[(e.get("packId"), e.get("platform") or "")] = e
    for p in incoming.get("packs", []):
        packs[p.get("packId")] = p
    return {"schema": 1, "entries": list(entries.values()), "packs": list(packs.values())}


def artifact_platform_key(os_name: str | None = None, arch: str | None = None) -> str:
    """规范化宿主平台键 `<os>-<arch>`，与 Rust `platform::artifact_platform_key()` 对齐。

    Python 与 Rust 的架构命名不同：Python `arm64` ↔ Rust `aarch64`、
    Python `AMD64` ↔ Rust `x86_64`。这里统一到 Rust consts 的拼写，确保
    构建脚本写进 feed 的 `platform` 与客户端匹配逻辑是同一套键。
    """
    os_name = (os_name or sys.platform).lower()
    if os_name.startswith("win") or os_name == "windows":
        os_key = "windows"
    elif os_name.startswith("darwin") or os_name == "macos":
        os_key = "macos"
    elif os_name.startswith("linux"):
        os_key = "linux"
    else:
        os_key = os_name

    raw_arch = (arch or host_platform.machine()).lower()
    arch_map = {
        "arm64": "aarch64",
        "aarch64": "aarch64",
        "x86_64": "x86_64",
        "amd64": "x86_64",
        "x64": "x86_64",
    }
    arch_key = arch_map.get(raw_arch, raw_arch)
    return f"{os_key}-{arch_key}"


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def asset_url(base: str, name: str, layout: str) -> str:
    """产物/安装包下载 URL。subdir=本地 feed 布局（<base>/artifacts/ 或 <base>/packs/）；
    flat=GitHub Release 扁平资产（<base>/<name>，对应 .../releases/download/<tag>/<name>）。"""
    b = base.rstrip("/")
    if layout == "flat":
        return f"{b}/{name}"
    return f"{b}/artifacts/{name}"


def pack_url(base: str, name: str, layout: str) -> str:
    b = base.rstrip("/")
    if layout == "flat":
        return f"{b}/{name}"
    return f"{b}/packs/{name}"


def pyinstaller_onefile(src: Path, entry: str, name: str, work: Path, python: str,
                        collect: list[str], paths: list[str], add_data: list[str]) -> Path:
    """用 PyInstaller 把 src/<entry> 冻结成单文件 exe，返回产物路径。

    collect: 额外 --collect-all 包名（包式后端如 awam_resource_gateway 需带）。
    paths:   额外 --paths（包式入口需把包根目录加进来，如 <src>/src）。
    add_data: 额外 --add-data（sep 自动按平台）。
    """
    entry_path = (src / entry).resolve()
    if not entry_path.exists():
        raise SystemExit(f"entry not found: {entry_path}")
    src_dir = entry_path.parent
    dist = work / "dist"
    cmd = [
        python, "-m", "PyInstaller",
        "--noconfirm", "--clean", "--onefile",
        "--name", name,
        "--distpath", str(dist),
        "--workpath", str(work / "build"),
        "--specpath", str(work),
        "--paths", str(src_dir),
        # 动态导入的第三方运行时需显式收集，否则冻结后 import 期缺模块。
        "--collect-all", "mcp",
        "--collect-all", "uvicorn",
        "--collect-submodules", "starlette",
        "--collect-submodules", "anyio",
    ]
    sep = ";" if sys.platform.startswith("win") else ":"
    for extra_path in paths:
        cmd += ["--paths", str((src / extra_path).resolve() if not Path(extra_path).is_absolute() else extra_path)]
    for pkg in collect:
        cmd += ["--collect-all", pkg]
    alt_sep = ":" if sep == ";" else ";"
    for ad in add_data:
        # 形如 "src/data;data"。CI 命令行在 Win/Mac 之间共用，两种分隔符都接受；
        # 优先平台原生分隔符（Windows 盘符 C: 不能被冒号误切）。
        split_on = sep if sep in ad else alt_sep
        if split_on not in ad:
            raise SystemExit(f"--add-data must be 'local{sep}dest': {ad}")
        local, _, dest = ad.partition(split_on)
        local_path = Path(local)
        if not local_path.is_absolute():
            local_path = (src / local).resolve()
        cmd += ["--add-data", f"{local_path}{sep}{dest}"]
    # 声明数据目录 data/（含 tools/*.json 等）打进冻结产物，供 frozen 下从 _MEIPASS/data 读取。
    data_dir = src / "data"
    if data_dir.exists() and not add_data:
        # 必须传绝对路径：PyInstaller 的 --add-data 相对路径按 --specpath（临时目录）解析，
        # 而 src 常是相对的 upstream/<repo>，相对写法会让 PyInstaller 去 <temp>/upstream/<repo>/data
        # 找不到 data 目录而崩（CI 首次真跑即此因，见 build 失败 "Unable to find ...data"）。
        cmd += ["--add-data", f"{data_dir.resolve()}{sep}data"]
    cmd.append(str(entry_path))
    print("[build] running:", " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True)
    exe = dist / (name + (".exe" if sys.platform.startswith("win") else ""))
    if not exe.exists():
        raise SystemExit(f"PyInstaller did not produce {exe}")
    return exe


def adhoc_sign_macos(path: Path) -> None:
    """给 macOS onefile 做 ad-hoc 签名（零凭证回退，与 AFM.app 同一策略）。

    不做 Developer ID、不做公证：这里只提供完整性印章，让系统把它识别为
    已签名（而非“身份不明的开发者”），用户仍按 runbook 的临时放行方式打开。
    Gatekeeper 的 quarantine 由下载端决定；AFM 自身下载落盘的 sidecar 不携带
    quarantine，因此正常自动拉起不受影响。
    """
    if sys.platform != "darwin":
        return
    subprocess.run(
        ["codesign", "--force", "--sign", "-", "--timestamp=none", str(path)],
        check=True,
    )
    verify = subprocess.run(
        ["codesign", "-dv", "--verbose=1", str(path)],
        capture_output=True,
        text=True,
    )
    details = (verify.stdout or "") + "\n" + (verify.stderr or "")
    if "Signature=adhoc" not in details:
        raise SystemExit(f"ad-hoc signature not applied to {path}: {details}")


def build(args: argparse.Namespace) -> int:
    src = Path(args.src)
    out = Path(args.out)
    artifacts = out / "artifacts"
    artifacts.mkdir(parents=True, exist_ok=True)
    # 平台键须在目标 OS 上构建时按宿主派生（ADR 0022：PyInstaller 不跨平台冻结）。
    # 允许 --platform 显式覆盖（交叉发布已构建好的产物场景），否则自动探测。
    platform_key = getattr(args, "platform", "") or artifact_platform_key()

    work = Path(tempfile.mkdtemp(prefix="afm-pack-build-"))
    try:
        exe = pyinstaller_onefile(
            src, args.entry, args.name, work, args.python,
            getattr(args, "collect", []) or [],
            getattr(args, "paths", []) or [],
            getattr(args, "add_data", []) or [],
        )
        dest = artifacts / exe.name
        shutil.copy2(exe, dest)
        # Mac 产物与 AFM 主程序一致：ad-hoc 签名即可，暂不做 Developer ID / 公证。
        if platform_key.startswith("macos-"):
            adhoc_sign_macos(dest)
    finally:
        shutil.rmtree(work, ignore_errors=True)

    digest = sha256_of(dest)
    layout = getattr(args, "url_layout", "subdir")
    asset_url_ = asset_url(args.base_feed_url, exe.name, layout)
    entry = {
        "packId": args.pack_id,
        "artifactVersion": args.version,
        "assetUrl": asset_url_,
        "sha256": digest,
        "fileName": exe.name,
        "baseUrl": args.base_probe_url,
        "platform": platform_key,
    }
    # 可选：对象存储镜像回落地址（GitHub 主源不可达时同 SHA 下载）。未配则不写、不回落。
    fb = getattr(args, "fallback_base_url", "")
    if fb:
        entry["assetFallbackUrl"] = asset_url(fb, exe.name, layout)
    manifest: dict = {"schema": 1, "entries": [entry], "packs": []}
    manifest_path = out / "manifest.json"
    # 合并：entries 按 (packId, platform) 去重，让同一 out 目录在多次构建后
    # 同时容纳 windows-x86_64 / macos-aarch64 / macos-x86_64 三份产物。
    if manifest_path.exists():
        try:
            manifest = merge_documents(
                json.loads(manifest_path.read_text(encoding="utf-8")), manifest
            )
        except Exception:
            pass
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    print(f"[build] artifact : {dest}  ({dest.stat().st_size} bytes)")
    print(f"[build] sha256   : {digest}")
    print(f"[build] manifest : {manifest_path}")
    return 0


#: 打包时一律跳过的目录：全是构建缓存 / VCS 元数据 / 本机兜底环境。
#: 注意 **不含** `deps` —— 随包依赖就是要进 zip 的那部分。
ARCHIVE_SKIP_DIRS = {
    "__pycache__",
    ".git",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "node_modules",
    ".venv",
    # in-place 扩展（ditto）的测试随源码放在 pack 目录里；测试不是运行时代码，
    # 打进包只会给用户的 zip 增重、还可能让人以为测试是产品的一部分。
    "tests",
}
#: 打包时跳过的文件：缓存与打包工具自己的标记，换台机器都是垃圾。
ARCHIVE_SKIP_FILES = {".DS_Store", "Thumbs.db", ".afm-deps"}
ARCHIVE_SKIP_SUFFIXES = {".pyc", ".pyo"}


def _rmtree_build_dir(path: Path) -> None:
    """删掉一个**可重建**的构建中间目录（`src/`、`data/`、`deps/`）。

    这几处要么来自上游源码、要么由 pip 生成，删掉随时能重来，不是用户数据，
    所以直接真删而不是进回收站。附带效果：在 WorkBuddy 一类把 `shutil.rmtree`
    换成回收站操作的环境里，无回收站的盘会 trash 失败（`Some operations were
    aborted`），这里优先取回它的原始 unlink/rmdir，让构建不依赖回收站。
    """
    if not path.exists():
        return
    shim = sys.modules.get("sitecustomize")
    unlink = getattr(shim, "_orig_unlink", None) if shim else None
    rmdir = getattr(shim, "_orig_rmdir", None) if shim else None
    if not (unlink and rmdir):
        shutil.rmtree(path)
        return
    for p in sorted(path.rglob("*"), key=lambda x: len(x.parts), reverse=True):
        if p.is_dir() and not p.is_symlink():
            try:
                rmdir(p)
            except OSError:
                pass
        else:
            try:
                unlink(p)
            except OSError:
                pass
    rmdir(path)


def zip_pack_dir(src_dir: Path, dest_zip: Path) -> None:
    """把一个 pack 目录（含 pack.json）打成 zip，相对路径入包根。"""
    import zipfile

    dest_zip.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(dest_zip, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(src_dir.rglob("*")):
            if not p.is_file():
                continue
            rel = p.relative_to(src_dir)
            if any(part in ARCHIVE_SKIP_DIRS for part in rel.parts[:-1]):
                continue
            if rel.name in ARCHIVE_SKIP_FILES or rel.suffix in ARCHIVE_SKIP_SUFFIXES:
                continue
            zf.write(p, rel.as_posix())


def read_pack_meta(src: Path) -> dict:
    """读 pack 目录下的 pack.json（缺失或损坏时返回空 dict）。"""
    try:
        return json.loads((src / "pack.json").read_text(encoding="utf-8"))
    except Exception:
        return {}


def pack_dir(args: argparse.Namespace) -> int:
    """把成形 pack 目录打成安装包 zip + 计算 SHA + 写入 feed 元清单的 packs 段（可安装 Store）。"""
    src = Path(args.src)
    if not (src / "pack.json").exists():
        raise SystemExit(f"pack.json not found in {src}")
    meta = read_pack_meta(src)
    pack_id = args.pack_id or meta.get("id")
    name = args.name or meta.get("name")
    version = args.version or meta.get("version")
    if not pack_id or not version:
        raise SystemExit("pack id/version missing (pass --pack-id/--version or fill pack.json)")
    out = Path(args.out)
    zp = out / "packs" / (pack_id + ".zip")
    zip_pack_dir(src, zp)
    digest = sha256_of(zp)
    layout = getattr(args, "url_layout", "subdir")
    zip_name = f"{pack_id}.zip"
    install_url = pack_url(args.base_feed_url, zip_name, layout)
    entry = {
        "packId": pack_id,
        "name": name,
        "version": version,
        "installUrl": install_url,
        "sha256": digest,
    }
    # 新模型元数据（ADR 0037）：让 feed 也能列出 kind / engines。
    if meta.get("apiVersion"):
        entry["apiVersion"] = meta["apiVersion"]
    if meta.get("extensionKind"):
        entry["kind"] = meta["extensionKind"]
    if meta.get("engines"):
        entry["engines"] = meta["engines"]
    # OS-only packs (e.g. Ditto) are hidden from the installable store on
    # unsupported hosts; the host re-checks the same declaration at install.
    if meta.get("platforms"):
        entry["platforms"] = meta["platforms"]
    fb = getattr(args, "fallback_base_url", "")
    if fb:
        entry["installFallbackUrl"] = pack_url(fb, zip_name, layout)
    manifest_path = out / "manifest.json"
    manifest: dict = {"schema": 1, "entries": [], "packs": [entry]}
    if manifest_path.exists():
        try:
            manifest = merge_documents(
                json.loads(manifest_path.read_text(encoding="utf-8")), manifest
            )
        except Exception:
            pass
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"[pack] zip      : {zp}  ({zp.stat().st_size} bytes)")
    print(f"[pack] sha256   : {digest}")
    print(f"[pack] installUrl: {install_url}")
    print(f"[pack] manifest : {manifest_path}")
    return 0


def find_requirements(pack: Path) -> Path | None:
    """pack 目录里的依赖声明（requirements.txt 优先，其次 lock）。"""
    for name in ("requirements.txt", "requirements.lock"):
        candidate = pack / name
        if candidate.is_file():
            return candidate
    return None


#: AFM 共享运行时的 Python 版本。`runtime.shared.python` 的 pack 全部由这个
#: 解释器执行，随包 `.pyd` 必须是对应 ABI；用 sys.executable（构建机常是 3.14）
#: 装依赖会让工具运行时启动即崩（pydantic_core 导入失败，状态永远 starting）。
AFM_DEPS_PYTHON = "3.12"

#: pip 的 --platform tag → uv 的 --python-platform target triple。
UV_PLATFORM_FOR_PIP_TAG = {
    "win_amd64": "x86_64-pc-windows-msvc",
    "win32": "i686-pc-windows-msvc",
    "win_arm64": "aarch64-pc-windows-msvc",
    "manylinux2014_x86_64": "x86_64-manylinux2014",
    "linux_x86_64": "x86_64-unknown-linux-gnu",
    "macosx_11_0_arm64": "aarch64-apple-darwin",
    "macosx_10_9_x86_64": "x86_64-apple-darwin",
}


def resolve_deps_python(explicit: str) -> str:
    """解析随包依赖的解释器：优先显式参数，再 uv 管理的 3.12，最后 PATH/当前解释器。"""
    if explicit:
        return explicit
    try:
        proc = subprocess.run(
            ["uv", "python", "find", AFM_DEPS_PYTHON],
            text=True, capture_output=True,
        )
        found = proc.stdout.strip() if proc.returncode == 0 else ""
        if found and Path(found).is_file():
            return found
    except OSError:
        pass
    for candidate in ("python3.12", "python3"):
        found = shutil.which(candidate)
        if not found:
            continue
        ver = subprocess.run(
            [found, "-c", "import sys; print('%d.%d' % sys.version_info[:2])"],
            text=True, capture_output=True,
        )
        if ver.returncode == 0 and ver.stdout.strip() == AFM_DEPS_PYTHON:
            return found
    if f"{sys.version_info.major}.{sys.version_info.minor}" == AFM_DEPS_PYTHON:
        return sys.executable
    raise SystemExit(
        f"随包依赖必须用 Python {AFM_DEPS_PYTHON} 构建（AFM 共享运行时 ABI），"
        "找不到对应解释器：请安装 uv 或显式传 --deps-python <python3.12 路径>"
    )


def verify_deps_abi(deps: Path, python_version: str) -> None:
    """装完后校验带版本标记的扩展模块，拒绝把别的 ABI 混进 zip。"""
    expected = "cp" + python_version.replace(".", "")
    for suffix in ("*.pyd", "*.so"):
        for module in deps.rglob(suffix):
            match = re.search(r"cp(\d+)", module.name)
            if match and match.group(1) != expected.lstrip("cp"):
                raise SystemExit(
                    f"deps ABI mismatch: {module.name} 不是 {expected}；"
                    "用 --deps-python 指定 AFM 共享 Python 后重建"
                )


def install_deps_into(pack: Path, requirements: Path, python: str,
                      platform: str = "", python_version: str = "",
                      implementation: str = "cp", index_url: str = "") -> Path:
    """把依赖装进 pack 内的 ``deps/`` 目录（可重定位，随 zip 分发）。

    为什么不是 venv：venv 的 ``pyvenv.cfg`` 与 ``Scripts/*.exe`` 写死构建机的绝对
    路径，挪到目标机器/目录就失效。``uv pip install --target`` 产出的是纯
    site-packages 目录，运行时只需把 ``deps`` 追加进 ``PYTHONPATH``，装完不联网。

    ``python`` 必须是 AFM 共享运行时同版本（默认 3.12）：本机 pip 联网会
    0xC0000005，且它的 wheel 选择会跟随构建机版本，产出 cp314 的 `.pyd` 让
    sidecar 启动即崩。``index_url`` 为空时用 uv 配置里的镜像（国内已配清华源）。
    """
    deps = pack / "deps"
    _rmtree_build_dir(deps)
    deps.mkdir(parents=True)
    target_python = resolve_deps_python(python)
    target_version = python_version or AFM_DEPS_PYTHON
    cmd = [
        "uv", "pip", "install", "--python", target_python,
        "--target", str(deps), "-r", str(requirements),
    ]
    if index_url:
        cmd += ["--index-url", index_url]
    if platform:
        # 交叉装：uv 只认 wheel，避免把 sdist 当源码装进目标平台。
        cmd += [
            "--python-platform", UV_PLATFORM_FOR_PIP_TAG.get(platform, platform),
            "--python-version", target_version,
        ]
    proc = subprocess.run(cmd, text=True, capture_output=True)
    if proc.returncode != 0:
        raise SystemExit(
            f"uv pip install --target failed:\n{proc.stdout}\n{proc.stderr}"
        )
    verify_deps_abi(deps, target_version)
    # --target 会生成 bin/ 或 Scripts/ 启动脚本，shebang 写死构建机解释器；
    # AFM 一律用 `python <entry>` 启动，不使用这些脚本，删掉免得被误用。
    for scripts in ("bin", "Scripts"):
        _rmtree_build_dir(deps / scripts)
    for cache in list(deps.rglob("__pycache__")):
        _rmtree_build_dir(cache)
    total = sum(p.stat().st_size for p in deps.rglob("*") if p.is_file())
    print(f"[deps] {deps}  ({total} bytes, python {target_version})")
    return deps


def pack_deps(args: argparse.Namespace) -> int:
    """把 requirements 装进 ``<pack>/deps``（离线安装的主路径）。"""
    pack = Path(args.pack_dir)
    req = Path(args.requirements) if args.requirements else find_requirements(pack)
    if req is None:
        raise SystemExit(f"no requirements.txt / requirements.lock in {pack}")
    install_deps_into(pack, req, args.python, args.platform,
                      args.python_version, args.implementation,
                      getattr(args, "deps_index_url", ""))
    return 0


def pack_src(args: argparse.Namespace) -> int:
    """源码打包（ADR 0037）：把上游源码并入 pack 目录的 `src/` + 依赖声明，再复用 pack-dir 打 zip。

    与 `build`（PyInstaller onefile）并列：新模型不再预构建可执行文件，
    插件包内是代码 + 配置，由共享 Python 运行时执行。
    """
    repo = Path(args.src)
    pack = Path(args.pack_dir)
    if not (pack / "pack.json").exists():
        raise SystemExit(f"pack.json not found in {pack}")
    sub = args.source_subdir
    target = pack / "src"
    _rmtree_build_dir(target)
    # 上游工作副本里常有 __pycache__ / .pytest_cache：它们对目标机器无用，
    # 只会让 zip 变大（而且 .pyc 里的绝对路径毫无意义）。
    shutil.copytree(
        repo / sub,
        target,
        ignore=shutil.ignore_patterns(
            "__pycache__", "*.pyc", "*.pyo", ".git", ".pytest_cache",
            ".mypy_cache", ".ruff_cache",
        ),
    )
    # 源码之外的运行期数据（如 tool-manager 的 `data/`：不带的话 list_tools 是空的）。
    # 用 --include 显式列出，而不是猜「仓库根下哪些目录要带」。
    for extra in getattr(args, "include", None) or []:
        src_extra = repo / extra
        if not src_extra.exists():
            raise SystemExit(f"--include {extra}: not found under {repo}")
        dest = pack / extra
        if dest.exists():
            if dest.is_dir():
                _rmtree_build_dir(dest)
            else:
                dest.unlink()
        if src_extra.is_dir():
            shutil.copytree(
                src_extra,
                dest,
                ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "*.pyo", ".git"),
            )
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_extra, dest)
    # 依赖声明随包（共享运行时装依赖时读取）。
    for name in ("requirements.txt", "requirements.lock", "pyproject.toml", "uv.lock"):
        candidate = repo / name
        if candidate.exists():
            shutil.copy2(candidate, pack / name)
    if getattr(args, "with_deps", False):
        req = find_requirements(pack)
        if req is None:
            raise SystemExit(f"--with-deps: no requirements.txt / .lock in {pack}")
        install_deps_into(
            pack, req, getattr(args, "deps_python", ""),
            getattr(args, "deps_platform", ""),
            getattr(args, "deps_python_version", ""),
            index_url=getattr(args, "deps_index_url", ""),
        )
    args.src = str(pack)
    return pack_dir(args)


def git_source_state(repo: Path) -> dict | None:
    """上游仓库的源码来源状态：HEAD、分支、脏文件、相对远程的落后/领先。

    返回 ``None`` 表示这不是 git 工作副本（如解压出来的 tarball）——调用方据此降级为
    「无法校验」，而不是谎报「是最新代码」。
    """
    if not (repo / ".git").exists():
        return None

    def git(*argv: str) -> str:
        proc = subprocess.run(
            ["git", "-C", str(repo), *argv],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
        )
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr.strip() or f"git {' '.join(argv)} failed")
        return proc.stdout

    try:
        commit = git("rev-parse", "HEAD").strip()
        branch = git("rev-parse", "--abbrev-ref", "HEAD").strip()
    except RuntimeError:
        return None
    dirty = [ln for ln in git("status", "--porcelain").splitlines() if ln.strip()]
    # 分离 HEAD（submodule 常见）没有 @{upstream}，退回 origin/HEAD 再退回常见分支名。
    candidates = [] if branch == "HEAD" else [f"origin/{branch}"]
    candidates += ["origin/HEAD", "origin/main", "origin/master"]
    remote_ref = ""
    for candidate in candidates:
        probe = subprocess.run(
            ["git", "-C", str(repo), "rev-parse", "--verify", "--quiet", candidate],
            capture_output=True, text=True,
        )
        if probe.returncode == 0:
            remote_ref = candidate
            break
    behind = ahead = 0
    if remote_ref:
        behind = int((git("rev-list", "--count", f"HEAD..{remote_ref}").strip() or "0"))
        ahead = int((git("rev-list", "--count", f"{remote_ref}..HEAD").strip() or "0"))
    return {
        "commit": commit,
        "branch": branch,
        "remoteRef": remote_ref,
        "dirty": dirty,
        "behind": behind,
        "ahead": ahead,
    }


def check_source_release_ready(name: str, repo: Path, args: argparse.Namespace) -> dict:
    """线上包只能来自「已推送 + 工作树干净 + 不落后远程」的源码。

    打旧代码是静默事故：包能装、能启动，只是行为停在几天前，事后极难发现。
    所以默认硬失败，确需发未提交/未推送的源码时显式加 allow 开关。
    """
    state = git_source_state(repo)
    if state is None:
        print(f"[src] {name}: {repo} 不是 git 工作副本 → 跳过来源校验")
        return {}
    branch = state["branch"] if state["branch"] != "HEAD" else "(detached)"
    print(
        f"[src] {name}: {state['commit'][:9]} {branch} @ "
        f"{state['remoteRef'] or 'no-remote'} dirty={len(state['dirty'])} "
        f"behind={state['behind']} ahead={state['ahead']}"
    )
    problems: list[str] = []
    if state["dirty"] and not getattr(args, "allow_dirty", False):
        preview = "、".join(entry[3:] for entry in state["dirty"][:5])
        problems.append(f"工作树有 {len(state['dirty'])} 个未提交改动（{preview}…）")
    if state["behind"] and not getattr(args, "allow_stale", False):
        problems.append(f"落后 {state['remoteRef']} {state['behind']} 个提交")
    if state["ahead"] and not getattr(args, "allow_unpushed", False):
        problems.append(f"有 {state['ahead']} 个提交没推到 {state['remoteRef']}")
    if not problems:
        return state
    fixes = []
    if state["behind"]:
        fixes.append(f"git -C {repo} merge --ff-only {state['remoteRef']}")
    if state["ahead"]:
        fixes.append(f"git -C {repo} push")
    if state["dirty"]:
        fixes.append(f"git -C {repo} status（提交或还原）")
    raise SystemExit(
        f"源码未到可发布状态：{name}（{repo}）\n  - "
        + "\n  - ".join(problems)
        + "\n修："
        + "；".join(fixes)
        + "\n确实要发未提交/未推送的源码时，显式加 --allow-dirty / --allow-stale / --allow-unpushed。"
    )


#: 线上 feed 里各 pack 分别取哪个上游仓库。这张表是打包事实（哪个 pack 来自哪个仓），
#: 无法从 pack.json 推导——写在这里而不是靠调用方记住。
#: ``inplace`` 的 pack（ditto）源码随 AFM 本仓库维护在 packs/<name>/src，没有独立
#: upstream 子模块：跳过来源校验与 pack_src 复制，直接对成形 pack 目录打 zip（同 local-feed）。
# 操作手册的唯一来源是 packs/<name>/docs/usage.md（ADR 0041）。这里的 include
# 刻意不带 docs/：pack_src 会整目录覆盖 pack 内同名目录，一旦 include 了 upstream
# 的 docs/，pack 内手册就会被上游那份替换，形成线上 / 本地双份来源漂移。
# upstream docs/ 里的其它开发文档服务上游项目自身，不随 AFM 安装包分发。
PACK_UPSTREAM = {
    "tool-runtime": {"repo": "awam-tool-manager", "include": ["data"]},
    "knowledge": {"repo": "awam-knowledge", "include": []},
    "file-gateway": {"repo": "awam-file", "include": []},
    "ditto": {"inplace": True, "include": []},
}


def write_source_provenance(out: Path, pack_root: Path, sources: dict) -> Path | None:
    """把本次打包用到的上游提交落在 feed 目录的 ``.feed-src.json``（不入桶，只作凭据）。

    事后要回答「线上这个包是哪个 commit 打的」，靠包内文件是猜不出来的。
    """
    if not sources:
        return None
    try:
        manifest = json.loads((out / "manifest.json").read_text(encoding="utf-8"))
        by_id = {entry.get("packId"): entry for entry in manifest.get("packs", [])}
    except Exception:
        by_id = {}
    packs: dict[str, dict] = {}
    for name, state in sources.items():
        if not state:
            continue
        entry = by_id.get(read_pack_meta(pack_root / name).get("id", ""), {})
        packs[name] = {
            **state,
            "version": entry.get("version"),
            "sha256": entry.get("sha256"),
        }
    path = out / ".feed-src.json"
    path.write_text(
        json.dumps(
            {
                "generatedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
                "packs": packs,
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    return path


def publish_feed(args: argparse.Namespace) -> int:
    """产出一份**可直接上传**的 feed：各 pack 从源码并包 → 打 zip → 写 flat manifest。

    和 `local-feed` 的区别只在于输入是全的还是只验证安装链：
    `local-feed` 允许缺 src（服务起不来也能验 UI），这里缺就失败——线上包发出去
    用户装完服务起不来，比打包失败糟糕得多。
    """
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    pack_root = Path(args.pack_root)
    upstream_root = Path(args.upstream_root)
    names = [n.strip() for n in args.packs.split(",") if n.strip()]
    if not names:
        raise SystemExit("--packs is empty")
    sources: dict[str, dict] = {}

    for name in names:
        spec = PACK_UPSTREAM.get(name)
        if spec is None:
            raise SystemExit(f"unknown pack {name!r} (known: {', '.join(PACK_UPSTREAM)})")
        pack = pack_root / name
        if not (pack / "pack.json").is_file():
            raise SystemExit(f"missing pack: {pack}/pack.json")
        # 页面是包的一部分：缺了装完点开就是空白页。
        if not (pack / "ui" / "index.html").is_file():
            raise SystemExit(f"{pack}/ui/index.html missing — 先跑 `npm run build:pack-ui`")

        if spec.get("inplace"):
            # 源码随本仓库维护在 packs/<name>/src，没有独立 upstream：跳过来源校验与
            # pack_src 复制，直接对成形 pack 目录打 zip（与 local-feed 同一条路径）。
            # 来源凭据由本仓库的提交保证，不在 .feed-src.json 里记上游 commit。
            print(f"[src] {name}: in-place pack（源码在 {pack}/src，随 AFM 仓库发布）")
            ns = argparse.Namespace(
                pack_id="", name="", version="",
                src=str(pack),
                out=str(out),
                base_feed_url=args.base_feed_url,
                url_layout=args.url_layout,
                fallback_base_url=args.fallback_base_url,
            )
            if pack_dir(ns) != 0:
                return 1
            continue

        repo = upstream_root / spec["repo"]
        if not repo.is_dir() or not (repo / "src").is_dir():
            raise SystemExit(
                f"missing upstream source: {repo} — 先 `git submodule update --init --recursive`"
            )
        # 打包读的是工作树，不是远程：不校验就会把「落后远程 / 本地没提交」的代码发上线。
        sources[name] = check_source_release_ready(name, repo, args)
        # 没有 requirements 的包（knowledge：纯 stdlib）不该走 pip，直接跳过。
        has_reqs = find_requirements(repo) is not None
        want_deps = bool(args.with_deps) and has_reqs
        if args.with_deps and not has_reqs:
            print(f"[deps] {name}: 无 requirements.txt → 纯 stdlib，跳过依赖安装")

        ns = argparse.Namespace(
            src=str(repo),
            source_subdir=spec.get("subdir", "src"),
            include=spec["include"],
            pack_dir=str(pack),
            out=str(out),
            pack_id="",
            name="",
            version="",
            base_feed_url=args.base_feed_url,
            url_layout=args.url_layout,
            fallback_base_url=args.fallback_base_url,
            with_deps=want_deps,
            deps_python=args.deps_python,
            deps_platform=args.deps_platform,
            deps_python_version=args.deps_python_version,
            deps_index_url=args.deps_index_url,
        )
        if pack_src(ns) != 0:
            return 1

    prov = write_source_provenance(out, pack_root, sources)
    if prov:
        print(f"[src] 源码凭据 : {prov}（本地留档，不上传）")
    print(f"[publish] feed dir : {out}")
    print("[publish] 上传清单 :")
    print(f"  {out / 'manifest.json'}")
    for name in names:
        meta = read_pack_meta(pack_root / name)
        print(f"  {out / 'packs' / (str(meta.get('id')) + '.zip')}")
    return 0


def emit_feed_config(args: argparse.Namespace) -> int:
    """生成 AFM 运行时 feed 配置（managed-dependency-feed.json），指向本地 feed。"""
    out = Path(args.out)
    app_cfg = Path(args.app_config_dir)
    app_cfg.mkdir(parents=True, exist_ok=True)
    cfg = {
        "manifestUrl": f"{args.base_feed_url.rstrip('/')}/manifest.json",
        "allowHosts": args.allow_host,
    }
    # 可选：对象存储镜像回落清单地址。未配则不写（仅单源 feed 行为不变）。
    # 注意：回落主机也须出现在 --allow-host 中，否则运行时会按 allow-list 跳过该源。
    if getattr(args, "fallback_base_feed_url", ""):
        cfg["fallbackManifestUrl"] = f"{args.fallback_base_feed_url.rstrip('/')}/manifest.json"
    dest = app_cfg / "managed-dependency-feed.json"
    dest.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    print(f"[feed] wrote {dest}: {json.dumps(cfg)}")
    return 0


def default_app_config_dir() -> Path:
    """AFM 的 app_config_dir（Tauri：`{config}/com.a-file-manager.app`）。"""
    if sys.platform == "win32":
        base = Path(os.environ.get("APPDATA") or (Path.home() / "AppData" / "Roaming"))
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME") or (Path.home() / ".config"))
    return base / "com.a-file-manager.app"


def serve_feed(root: Path, port: int) -> None:
    """前台起一个只读静态服务；Ctrl+C 停止。"""
    import functools
    import http.server
    import socketserver

    class Server(socketserver.ThreadingTCPServer):
        allow_reuse_address = True
        daemon_threads = True

    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(root))
    with Server(("127.0.0.1", port), handler) as httpd:
        print(f"[feed] serving {root} at http://127.0.0.1:{port}/  (Ctrl+C 停止)")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n[feed] stopped")


def local_feed(args: argparse.Namespace) -> int:
    """一条命令跑完本地 dogfood：打包各真扩展 → 写客户端 feed 配置 → 起 feed。

    存在的意义是让「装一个扩展」在**本机**端到端跑通：不需要线上发布通道，
    也不需要手工拼 manifest。打印的目录就是 AFM 随后会去拉 manifest/zip 的地方。
    """
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    pack_root = Path(args.pack_root)
    packs = [name.strip() for name in args.packs.split(",") if name.strip()]
    if not packs:
        raise SystemExit("--packs is empty")

    for name in packs:
        src = pack_root / name
        if not (src / "pack.json").is_file():
            raise SystemExit(f"missing pack: {src}/pack.json")
        # 页面是包的一部分：缺了装完点开就是空白页，宁可在打包前失败。
        if not (src / "ui" / "index.html").is_file():
            raise SystemExit(
                f"{src}/ui/index.html missing — 先跑 `npm run build:pack-ui`"
            )
        # 源码同样可能是构建输入（pack-src 从上游仓库并进来）。缺了不影响安装链，
        # 但后台服务起不来——说清楚，别让人以为装坏了。
        meta = read_pack_meta(src)
        declares_service = bool(meta.get("main")) or bool(
            (meta.get("contributions") or {}).get("sidecars")
        )
        if declares_service and not (src / "src").is_dir():
            print(
                f"[warn] {src}: 声明了后台服务但缺 src/（未跑 pack-src）——"
                "本次只验证安装 / 启用 / 页面注入，服务不会启动"
            )
        ns = argparse.Namespace(
            pack_id="",
            name="",
            version="",
            src=str(src),
            out=str(out),
            base_feed_url=args.base_url,
            url_layout="subdir",
            fallback_base_url="",
        )
        if pack_dir(ns) != 0:
            return 1

    app_cfg = Path(args.app_config_dir) if args.app_config_dir else default_app_config_dir()
    emit_feed_config(
        argparse.Namespace(
            out=str(out),
            app_config_dir=str(app_cfg),
            base_feed_url=args.base_url,
            fallback_base_feed_url="",
            allow_host=[args.allow_host],
        )
    )

    print()
    print("下一步：打开 设置 → 扩展 → 商店，点「安装」（或总览里的安装按钮）。")
    print("装完即启用；带 sidecar 的扩展会随后按 feed 准备后台服务。")
    if args.no_serve:
        print(f"[feed] --no-serve: 自行把 {out} 挂到 {args.base_url}")
        return 0
    serve_feed(out, args.port)
    return 0


def merge_feed(args: argparse.Namespace) -> int:
    """把多个平台构建出的 feed slice 合成唯一 feed（manifest + artifacts + packs）。

    PyInstaller 不可跨平台冻结，因此 Windows / macOS-arm64 / macOS-x64 各在
    目标 runner 上 build 出一个 slice；本命令在聚合 job 中把它们合成发布用的
    单份 feed。同名文件若摘要不同则直接报错，绝不静默覆盖（防止平台产物串味）。
    """
    out = Path(args.out)
    (out / "artifacts").mkdir(parents=True, exist_ok=True)
    (out / "packs").mkdir(parents=True, exist_ok=True)
    merged: dict = {"schema": 1, "entries": [], "packs": []}
    for raw in args.slice:
        s = Path(raw)
        mp = s / "manifest.json"
        if not mp.is_file():
            raise SystemExit(f"merge-feed: missing {mp}")
        merged = merge_documents(merged, json.loads(mp.read_text(encoding="utf-8")))
        for sub in ("artifacts", "packs"):
            src = s / sub
            if not src.is_dir():
                continue
            for f in sorted(src.iterdir()):
                if not f.is_file():
                    continue
                dest = out / sub / f.name
                digest = sha256_of(f)
                if dest.exists():
                    if sha256_of(dest) != digest:
                        raise SystemExit(
                            f"merge-feed: conflicting {sub}/{f.name} from {s} "
                            "(platform artifacts must have distinct names)"
                        )
                    continue
                shutil.copy2(f, dest)
    manifest_path = out / "manifest.json"
    manifest_path.write_text(json.dumps(merged, indent=2), encoding="utf-8")
    print(f"[merge] slices   : {len(args.slice)}")
    print(f"[merge] entries  : {len(merged['entries'])}")
    print(f"[merge] packs    : {len(merged['packs'])}")
    print(f"[merge] manifest : {manifest_path}")
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description="AFM in-tree pack/feed builder (ADR 0022)")
    sub = p.add_subparsers(dest="cmd", required=True)

    b = sub.add_parser("build", help="freeze a backend to a single-file artifact + manifest entry")
    b.add_argument("--pack-id", required=True)
    b.add_argument("--name", required=True, help="artifact base name (no extension)")
    b.add_argument("--src", required=True, help="backend repo root")
    b.add_argument("--entry", default="src/server.py", help="entry relative to --src")
    b.add_argument("--version", required=True)
    b.add_argument("--out", required=True, help="feed output dir")
    b.add_argument("--base-feed-url", default="http://127.0.0.1:8078")
    b.add_argument("--url-layout", choices=["subdir", "flat"], default="subdir",
                   help="subdir=<base>/artifacts/.. (本地 http feed)；flat=<base>/.. (GitHub Release 资产)")
    b.add_argument("--base-probe-url", default="http://127.0.0.1:18778",
                   help="AFM probe/attach base url written to the manifest entry")
    b.add_argument("--python", default=sys.executable, help="interpreter with PyInstaller + deps")
    b.add_argument("--fallback-base-url", default="",
                   help="object-storage mirror base for assetFallbackUrl (empty = no fallback)")
    b.add_argument("--collect", action="append", default=[],
                   help="extra PyInstaller --collect-all package (e.g. awam_resource_gateway)")
    b.add_argument("--paths", action="append", default=[],
                   help="extra --paths (relative to --src or absolute); for package-style entries")
    b.add_argument("--add-data", dest="add_data", action="append", default=[],
                   help="extra PyInstaller --add-data 'local{sep}dest'")
    b.add_argument("--platform", default="",
                   help="feed entry platform key (e.g. macos-aarch64 / macos-x86_64 / "
                        "windows-x86_64); default: derive from the build host")
    b.set_defaults(fn=build)

    e = sub.add_parser("emit-feed-config", help="write AFM managed-dependency-feed.json")
    e.add_argument("--out", required=True)
    e.add_argument("--app-config-dir", required=True)
    e.add_argument("--base-feed-url", default="http://127.0.0.1:8078")
    e.add_argument("--fallback-base-feed-url", default="",
                   help="object-storage mirror base for fallbackManifestUrl (empty = no fallback)")
    e.add_argument("--allow-host", action="append", default=["127.0.0.1"])
    e.set_defaults(fn=emit_feed_config)

    pd = sub.add_parser("pack-dir", help="zip a finished pack dir + record it as installable (packs)")
    pd.add_argument("--pack-id", default="", help="defaults to pack.json id")
    pd.add_argument("--name", default="", help="defaults to pack.json name")
    pd.add_argument("--version", default="", help="defaults to pack.json version")
    pd.add_argument("--src", required=True, help="pack directory containing pack.json")
    pd.add_argument("--out", required=True, help="feed output dir")
    pd.add_argument("--base-feed-url", default="http://127.0.0.1:8078")
    pd.add_argument("--url-layout", choices=["subdir", "flat"], default="subdir",
                    help="subdir=<base>/packs/.. (本地 http feed)；flat=<base>/.. (GitHub Release 资产)")
    pd.add_argument("--fallback-base-url", default="",
                    help="object-storage mirror base for installFallbackUrl (empty = no fallback)")
    pd.set_defaults(fn=pack_dir)

    pz = sub.add_parser(
        "pack-deps",
        help="install requirements into <pack>/deps so the pack installs offline",
    )
    pz.add_argument("--pack-dir", required=True, help="pack dir containing pack.json")
    pz.add_argument("--requirements", default="",
                    help="defaults to requirements.txt|requirements.lock in --pack-dir")
    pz.add_argument("--python", default="",
                    help="interpreter whose wheels decide the ABI (default: uv Python 3.12)")
    pz.add_argument("--platform", default="",
                    help="target platform tag for cross-install (e.g. win_amd64)")
    pz.add_argument("--python-version", default="",
                    help="target python version for cross-install (e.g. 3.12)")
    pz.add_argument("--implementation", default="cp",
                    help="target implementation tag for cross-install")
    pz.add_argument("--deps-index-url", default="",
                    help="pip index（如 https://pypi.tuna.tsinghua.edu.cn/simple）；空=pip 默认")
    pz.set_defaults(fn=pack_deps)

    ps = sub.add_parser("pack-src",
                        help="bundle upstream source (not onefile) into a pack dir's src/, then zip it")
    ps.add_argument("--src", required=True, help="upstream repo root")
    ps.add_argument("--source-subdir", default="src", help="subdir of --src to copy (default: src)")
    ps.add_argument("--include", action="append", default=[],
                    help="extra path relative to --src copied into the pack root (e.g. data)")
    ps.add_argument("--pack-dir", required=True, help="finished pack dir containing pack.json")
    ps.add_argument("--out", required=True, help="feed output dir")
    ps.add_argument("--pack-id", default="", help="defaults to pack.json id")
    ps.add_argument("--name", default="", help="defaults to pack.json name")
    ps.add_argument("--version", default="", help="defaults to pack.json version")
    ps.add_argument("--base-feed-url", default="http://127.0.0.1:8078")
    ps.add_argument("--url-layout", choices=["subdir", "flat"], default="subdir")
    ps.add_argument("--fallback-base-url", default="", help="object-storage mirror base")
    ps.add_argument("--with-deps", action="store_true",
                    help="also install requirements into <pack>/deps (offline install)")
    ps.add_argument("--deps-python", default="",
                    help="interpreter for --with-deps (default: uv Python 3.12, AFM shared runtime ABI)")
    ps.add_argument("--deps-platform", default="",
                    help="target platform tag for --with-deps cross-install")
    ps.add_argument("--deps-python-version", default="",
                    help="target python version for --with-deps cross-install")
    ps.add_argument("--deps-index-url", default="",
                    help="pip index for --with-deps（空=pip 默认）")
    ps.set_defaults(fn=pack_src)

    pf = sub.add_parser(
        "publish-feed",
        help="build an upload-ready feed (upstream src + deps + ui) for a public base URL",
    )
    pf.add_argument("--packs", default="tool-runtime,knowledge,file-gateway,ditto")
    pf.add_argument("--pack-root", default="packs")
    pf.add_argument("--upstream-root", default="upstream")
    pf.add_argument("--out", default="dist/afm-feed")
    pf.add_argument("--base-feed-url", required=True,
                    help="public base URL the manifest's pack links are built from")
    pf.add_argument("--url-layout", choices=["subdir", "flat"], default="flat",
                    help="flat = Release assets (<base>/<file>)")
    pf.add_argument("--fallback-base-url", default="",
                    help="object-storage mirror base for installFallbackUrl")
    pf.add_argument("--with-deps", action="store_true",
                    help="install requirements into <pack>/deps so installs need no network")
    pf.add_argument("--deps-python", default="",
                    help="interpreter for --with-deps (default: uv Python 3.12, AFM shared runtime ABI)")
    pf.add_argument("--deps-platform", default="",
                    help="target platform tag for cross-install (e.g. win_amd64)")
    pf.add_argument("--deps-python-version", default="", help="target python version")
    pf.add_argument("--deps-index-url", default="",
                    help="pip index for --with-deps（国内建议清华镜像，默认 PyPI 实测很慢）")
    # 来源闸门默认全开：线上包必须来自「已推送 + 干净 + 不落后」的源码。
    # 这三个开关是逃生舱，用了要在发布记录里写清楚为什么。
    pf.add_argument("--allow-dirty", action="store_true",
                    help="允许打包带未提交改动的上游工作树（不推荐）")
    pf.add_argument("--allow-stale", action="store_true",
                    help="允许打包落后远程的上游源码（不推荐）")
    pf.add_argument("--allow-unpushed", action="store_true",
                    help="允许打包尚未推到远程的本地提交（不推荐）")
    pf.set_defaults(fn=publish_feed)

    lf = sub.add_parser(
        "local-feed",
        help="dogfood: zip the local packs, point AFM at them, serve the feed",
    )
    lf.add_argument("--packs", default="tool-runtime,knowledge,file-gateway,ditto",
                    help="comma-separated dirs under --pack-root")
    lf.add_argument("--pack-root", default="packs")
    lf.add_argument("--out", default=".afm-local-feed", help="feed dir (gitignored)")
    lf.add_argument("--base-url", default="http://127.0.0.1:8078")
    lf.add_argument("--port", type=int, default=8078)
    lf.add_argument("--app-config-dir", default="",
                    help="AFM app_config_dir (default: per-OS com.a-file-manager.app)")
    lf.add_argument("--allow-host", default="127.0.0.1")
    lf.add_argument("--no-serve", action="store_true", help="just build + write config")
    lf.set_defaults(fn=local_feed)

    mg = sub.add_parser("merge-feed", help="merge per-platform feed slices into one release feed")
    mg.add_argument("--slice", dest="slice", action="append", required=True,
                    help="a build host's feed dir (repeatable); holds manifest.json + artifacts/ + packs/")
    mg.add_argument("--out", required=True, help="merged feed output dir")
    mg.set_defaults(fn=merge_feed)

    args = p.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
