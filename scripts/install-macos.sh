#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
#
# macOS 无 Developer ID 发布路径的一键安装脚本。
#
# Gatekeeper 会拦截任何带 com.apple.quarantine 的未公证 .app；macOS 15+
# 又移除了 Finder 右键 →「打开」的单次放行入口。这个脚本在 App 落盘后
# 主动清掉隔离属性，因此安装完成后双击即可使用，不需要 Developer ID。
#
# 重要：脚本自身也会从下载的 DMG 继承隔离属性。macOS 15+ 对隔离的 shell
# 脚本同样做 Gatekeeper 评估，直接从 /Volumes 挂载卷用 bash 执行会被强杀
# （SIGKILL + “Apple 无法验证…”弹窗），并不是脚本内容有问题。
# 请先复制到本地并清除隔离，再用 bash 执行：
#   mkdir -p ~/Downloads/afm-install
#   cp -R "/Volumes/A File Manager/A File Manager.app" ~/Downloads/afm-install/
#   cp "/Volumes/A File Manager/安装-A-File-Manager.sh" ~/Downloads/afm-install/
#   xattr -dr ~/Downloads/afm-install
#   bash ~/Downloads/afm-install/安装-A-File-Manager.sh
#
# 独立 Release 资产（A.File.Manager_<版本>_macos-install.sh）同理：先清掉
# 自身隔离，再和解压出的 App 放同一目录执行。
#
# Usage:
#   bash scripts/install-macos.sh [--app "/path/to/A File Manager.app"] \
#                                 [--apps-dir /Applications] [--no-open]

set -euo pipefail

APP_NAME="A File Manager.app"
BIN_NAME="a-file-manager"
APPS_DIR="/Applications"
SOURCE_APP=""
NO_OPEN=0

usage() {
  # 打印文件顶部的连续注释块，避免硬编码行号。
  awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"
}

die() {
  printf '错误: %s\n' "$*" >&2
  exit 1
}

# macOS 15+ 在读取阶段就会拦截带 com.apple.quarantine 的脚本；能执行到这里的
# 隔离脚本（例如独立 Release 资产下载后未被即时拦截）给出可复制的修复指引。
if command -v xattr >/dev/null 2>&1; then
  if [ -n "$(xattr -p com.apple.quarantine "$0" 2>/dev/null || true)" ]; then
    cat >&2 <<EOF
错误：安装脚本自身带有下载隔离属性（com.apple.quarantine）。
macOS 15+ 会因此拦截脚本并强杀进程，请先清掉隔离再运行：

    xattr -d com.apple.quarantine "$0"
    bash "$0"

如果脚本位于只读的 DMG 挂载卷里，先把它和 App 拷到本地：

    mkdir -p ~/Downloads/afm-install
    cp -R "/Volumes/A File Manager/A File Manager.app" ~/Downloads/afm-install/
    cp "$0" ~/Downloads/afm-install/
    xattr -dr ~/Downloads/afm-install
    bash ~/Downloads/afm-install/"$(basename "$0")"
EOF
    exit 1
  fi
fi

while [ "$#" -gt 0 ]; do
  case "$1" in
    --app)
      [ "$#" -ge 2 ] || die "--app 需要一个路径参数"
      SOURCE_APP="$2"
      shift 2
      ;;
    --apps-dir)
      [ "$#" -ge 2 ] || die "--apps-dir 需要一个目录参数"
      APPS_DIR="$2"
      shift 2
      ;;
    --no-open)
      NO_OPEN=1
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      die "未知参数: $1"
      ;;
  esac
done

if [ -z "${SOURCE_APP}" ]; then
  SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
  SOURCE_APP="${SCRIPT_DIR}/${APP_NAME}"
fi

if [ ! -d "${SOURCE_APP}" ]; then
  die "找不到 App: ${SOURCE_APP}。请把脚本与 A File Manager.app 放在同一目录（推荐从 DMG 根目录运行），或用 --app 指定 App 路径。"
fi
[ -x "${SOURCE_APP}/Contents/MacOS/${BIN_NAME}" ] || die "包内可执行文件缺失或不可执行: ${SOURCE_APP}"

if ! command -v codesign >/dev/null 2>&1; then
  die "需要 macOS 的 codesign 工具"
fi

# 只接受 ad-hoc / Developer ID 签名有效的包；损坏的包不要装。
if ! codesign --verify --deep --strict "${SOURCE_APP}" >/dev/null 2>&1; then
  die "App 签名校验失败，请从官方 Release 重新下载: ${SOURCE_APP}"
fi

mkdir -p "${APPS_DIR}" || die "无法创建安装目录: ${APPS_DIR}"
[ -w "${APPS_DIR}" ] || die "没有写入 ${APPS_DIR} 的权限；请在终端执行 sudo bash \"$0\""

DEST="${APPS_DIR}/${APP_NAME}"

# 旧版本移入废纸篓而不是直接删除：安装失败时仍可恢复。
if [ -e "${DEST}" ]; then
  STAMP="$(date +%Y%m%d-%H%M%S)"
  TRASH_DIR="${HOME}/.Trash"
  mkdir -p "${TRASH_DIR}"
  TRASH_DEST="${TRASH_DIR}/A File Manager ${STAMP}.app"
  mv "${DEST}" "${TRASH_DEST}" || die "无法移走旧版本: ${DEST}"
  printf '旧版本已移入废纸篓: %s\n' "${TRASH_DEST}"
fi

if ! command -v ditto >/dev/null 2>&1; then
  die "需要 macOS 的 ditto 工具"
fi
ditto "${SOURCE_APP}" "${DEST}" || die "复制失败: ${DEST}"

# 关键步骤：ditto 会从隔离的源继承 quarantine，落盘后必须清掉。
# provenance 是 macOS 15 的受系统保护属性，能不能删取决于系统版本；
# 真正触发 Gatekeeper 的是 quarantine，删不掉 provenance 不影响启动。
xattr -dr com.apple.quarantine "${DEST}" 2>/dev/null || true
xattr -dr com.apple.provenance "${DEST}" 2>/dev/null || true

if [ -n "$(xattr -p com.apple.quarantine "${DEST}" 2>/dev/null || true)" ]; then
  die "隔离属性未能清除，请手动执行: xattr -dr com.apple.quarantine \"${DEST}\""
fi
codesign --verify --deep --strict "${DEST}" >/dev/null 2>&1 || die "复制后签名校验失败: ${DEST}"

printf '安装完成: %s\n' "${DEST}"
printf '已清除下载隔离属性，之后双击即可打开，无需系统设置或右键放行。\n'

if [ "${NO_OPEN}" -eq 0 ]; then
  open "${DEST}"
  printf '已启动 A File Manager。\n'
fi
