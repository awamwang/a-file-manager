"""导出当前 AFM 现场快照。文件管理器没有独立渲染管线。"""

from __future__ import annotations

import json
from typing import Any

from cli_anything.afm.core.session import Session
from cli_anything.afm.core.store import locked_save_json

EXPORT_PRESETS = {
    "snapshot": "写出当前工作组、固定标签、收藏与浏览路径",
}


def render(session: Session, output_path: str, preset: str = "snapshot", overwrite: bool = False) -> dict[str, Any]:
    if preset not in EXPORT_PRESETS:
        raise ValueError(f"Unknown export preset: {preset}")
    import os

    if os.path.exists(output_path) and not overwrite:
        raise FileExistsError(f"Output exists: {output_path}")
    payload = session.snapshot()
    locked_save_json(output_path, payload)
    size = os.path.getsize(output_path)
    with open(output_path, encoding="utf-8") as handle:
        json.load(handle)
    return {"output": output_path, "format": "json", "preset": preset, "file_size": size}
