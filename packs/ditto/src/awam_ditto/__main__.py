# SPDX-License-Identifier: MIT
"""awam-ditto 服务入口：AFM 托管 sidecar 经此启动。"""
from __future__ import annotations

import sys

from .service import main

if __name__ == "__main__":
    sys.exit(main())
