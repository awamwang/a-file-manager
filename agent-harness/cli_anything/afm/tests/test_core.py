"""AFM CLI 单元测试：合成数据，不依赖桌面进程。"""

from __future__ import annotations

import json
import os
import subprocess

import pytest

from cli_anything.afm.core.export import EXPORT_PRESETS, render
from cli_anything.afm.core.favorites import add_favorite, list_favorites, remove_favorite
from cli_anything.afm.core.paths import (
    assert_os_path,
    favorite_store_path,
    normalize_for_comparison,
    to_native_fs_path,
)
from cli_anything.afm.core.pins import add_pin, list_pins, remove_pin
from cli_anything.afm.core.project import create_project, info_project, list_profiles
from cli_anything.afm.core.session import Session
from cli_anything.afm.core.store import (
    default_document,
    load_work_groups,
    parse_work_groups,
    validate_display_name,
)
from cli_anything.afm.core.work_groups import (
    add_member,
    create_group,
    delete_group,
    rename_group,
    switch_group,
)
from cli_anything.afm.utils.bounded_io import BoundedIoTimeout, run_bounded


@pytest.fixture
def config_dir(tmp_path):
    path = tmp_path / "cfg"
    path.mkdir()
    return str(path)


@pytest.fixture
def session(config_dir):
    sess = Session()
    sess.bind(config_dir)
    return sess


def test_to_native_fs_path_strips_trailing_slash():
    native = to_native_fs_path("/tmp/demo/")
    assert not native.endswith("/") or native == "/"


def test_assert_os_path_rejects_uri():
    with pytest.raises(ValueError):
        assert_os_path("awam://files")
    with pytest.raises(ValueError):
        assert_os_path("")


def test_favorite_store_path_rewrites_slash():
    assert favorite_store_path(" /tmp/a ") == "\\tmp\\a"


def test_normalize_for_comparison_uses_native():
    assert normalize_for_comparison("/tmp/a/") == to_native_fs_path("/tmp/a/")


def test_default_document_has_default_group():
    document = default_document()
    assert document["activeWorkGroupId"] == "default-work-group"
    assert document["workGroups"][0]["isDefault"] is True
    assert document["pinnedTabs"] == []


def test_parse_legacy_pinned_tab():
    raw = json.dumps(
        {
            "workGroups": default_document()["workGroups"],
            "activeWorkGroupId": "default-work-group",
            "pinnedTab": {"path": "/tmp/pin", "name": "pin", "type": "directory", "stripIndex": 2},
        }
    )
    document, migrated = parse_work_groups(raw)
    assert migrated is True
    assert document["pinnedTabs"][0]["path"] == "/tmp/pin"


def test_validate_display_name_rules():
    assert validate_display_name("  Focus  ") == "Focus"
    with pytest.raises(ValueError):
        validate_display_name("   ")
    with pytest.raises(ValueError):
        validate_display_name("x" * 41)


def test_create_project_writes_native_files(config_dir):
    info = create_project(config_dir)
    assert os.path.isfile(os.path.join(config_dir, "work-groups.json"))
    assert os.path.isfile(os.path.join(config_dir, "favorites.json"))
    assert info["activeWorkGroupId"] == "default-work-group"
    assert list_profiles() == ["default"]
    assert info_project(config_dir)["configDir"] == os.path.abspath(config_dir)


def test_create_rename_switch_delete_group(session):
    created = create_group(session, "Focus")["created"]
    renamed = rename_group(session, created["id"], "Deep Work")
    names = [group["name"] for group in renamed["document"]["workGroups"]]
    assert "Deep Work" in names
    switch_group(session, "default-work-group")
    deleted = delete_group(session, created["id"])
    ids = [group["id"] for group in deleted["document"]["workGroups"]]
    assert created["id"] not in ids


def test_cannot_delete_default_group(session):
    with pytest.raises(RuntimeError, match="DEFAULT_WORK_GROUP_FORBIDDEN"):
        delete_group(session, "default-work-group")


def test_add_member_is_idempotent(session, tmp_path):
    folder = tmp_path / "member"
    folder.mkdir()
    add_member(session, "default-work-group", str(folder))
    document = add_member(session, "default-work-group", str(folder))["document"]
    members = document["workGroups"][0]["memberPaths"]
    assert len(members) == 1


def test_pin_add_reindexes_left_block(session):
    add_pin(session, "/tmp/a")
    add_pin(session, "/tmp/b")
    pins = list_pins(session)
    assert [pin["path"] for pin in pins] == [to_native_fs_path("/tmp/a"), to_native_fs_path("/tmp/b")]
    assert [pin["stripIndex"] for pin in pins] == [0, 1]
    remove_pin(session, "/tmp/a")
    pins = list_pins(session)
    assert pins[0]["stripIndex"] == 0


def test_favorites_round_trip(session, tmp_path):
    folder = tmp_path / "fav"
    folder.mkdir()
    add_favorite(session, str(folder))
    items = list_favorites(session)
    assert len(items) == 1
    remove_favorite(session, str(folder))
    assert list_favorites(session) == []


def test_session_undo_restores_groups(session):
    create_group(session, "Temp")
    assert len(load_work_groups(session.config_dir)["workGroups"]) == 2
    session.undo()
    assert len(load_work_groups(session.config_dir)["workGroups"]) == 1
    session.redo()
    assert len(load_work_groups(session.config_dir)["workGroups"]) == 2


def test_export_snapshot_writes_json(session, tmp_path):
    out = tmp_path / "snap.json"
    result = render(session, str(out), preset="snapshot", overwrite=True)
    assert result["file_size"] > 0
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert "workGroups" in payload
    assert "snapshot" in EXPORT_PRESETS


def test_dry_run_does_not_write(session):
    create_group(session, "Ghost", dry_run=True)
    names = [group["name"] for group in load_work_groups(session.config_dir)["workGroups"]]
    assert "Ghost" not in names


def test_bounded_io_timeout(monkeypatch):
    def boom(*_args, **_kwargs):
        raise subprocess.TimeoutExpired(cmd="worker", timeout=0.1)

    monkeypatch.setattr("cli_anything.afm.utils.bounded_io.subprocess.run", boom)
    with pytest.raises(BoundedIoTimeout):
        run_bounded("probe", {"path": "/tmp"}, timeout=0.1)


def test_bounded_probe_real_dir(tmp_path):
    data = run_bounded("probe", {"path": str(tmp_path)}, timeout=5)
    assert data["exists"] is True
    assert data["isDir"] is True
