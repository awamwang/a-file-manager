# SPDX-License-Identifier: MIT
"""awam-ditto 服务入口：AFM 托管 sidecar 经此启动。"""
from __future__ import annotations

import sys

# 绝对导入：AFM 托管 sidecar 以 `python <pack>/src/awam_ditto/__main__.py` 方式运行本文件
# （shared-python runtime 把 command 当脚本文件、不加 `-m`），此时包上下文为空，相对导入
# `from .service` 会抛 ImportError 导致进程秒退、健康态永远 unhealthy、无法开机自启。
# 与 awam_knowledge 的 __main__ 同一约定：靠 PYTHONPATH=src 用绝对导入。
from awam_ditto.service import main

if __name__ == "__main__":
    sys.exit(main())
