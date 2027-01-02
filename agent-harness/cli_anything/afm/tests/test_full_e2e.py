"""AFM CLI E2E：真实目录、真实 JSON 存储、已安装命令。"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys

import pytest

from cli_anything.afm.core.export import render
from cli_anything.afm.core.navigator import list_path, open_path, probe_path
from cli_anything.afm.core.session import Session


def _resolve_cli(name: str) -> list[str]:
    force = os.environ.get("CLI_ANYTHING_FORCE_INSTALLED", "").strip() == "1"
    path = shutil.which(name)
    if path:
        print(f"[_resolve_cli] Using installed command: {path}")
        return [path]
    if force:
        raise RuntimeError(f"{name} not found in PATH. Install with: pip install -e .")
    module = "cli_anything.afm.afm_cli"
    print(f"[_resolve_cli] Falling back to: {sys.executable} -m {module}")
    return [sys.executable, "-m", module]


@pytest.fixture
def workspace(tmp_path):
    root = tmp_path / "browse"
    root.mkdir()
    (root / "visible.txt").write_text("hello", encoding="utf-8")
    (root / ".hidden").write_text("secret", encoding="utf-8")
    nested = root / "folder"
    nested.mkdir()
    (nested / "inside.md").write_text("doc", encoding="utf-8")
    cfg = tmp_path / "cfg"
    cfg.mkdir()
    return {"root": root, "cfg": cfg, "tmp": tmp_path}


class TestNavigatorRealFiles:
    def test_list_hides_dotfiles_and_sorts_dirs_first(self, workspace):
        listing = list_path(str(workspace["root"]), show_hidden=False, timeout=5)
        names = [entry["name"] for entry in listing["entries"]]
        assert "folder" in names
        assert "visible.txt" in names
        assert ".hidden" not in names
        assert names[0] == "folder"
        assert listing["dirCount"] == 1
        assert listing["fileCount"] == 1
        print(f"\n  LISTING: {listing['path']} n={len(listing['entries'])}")

    def test_list_show_hidden(self, workspace):
        listing = list_path(str(workspace["root"]), show_hidden=True, timeout=5)
        names = [entry["name"] for entry in listing["entries"]]
        assert ".hidden" in names

    def test_symlink_keeps_link_entry(self, workspace):
        target = workspace["root"] / "folder"
        link = workspace["root"] / "alias"
        try:
            os.symlink(target, link)
        except OSError:
            pytest.skip("symlink not permitted")
        listing = list_path(str(workspace["root"]), timeout=5)
        alias = next(entry for entry in listing["entries"] if entry["name"] == "alias")
        assert alias.get("isLink") is True
        print(f"\n  LINK: {alias}")

    def test_open_and_probe(self, workspace):
        session = Session()
        session.bind(str(workspace["cfg"]))
        opened = open_path(session, str(workspace["root"]), timeout=5)
        assert opened["opened"]["isDir"] is True
        probed = probe_path(str(workspace["root"] / "visible.txt"), timeout=5)
        assert probed["isFile"] is True


class TestNativeStoreRoundTrip:
    def test_work_group_and_pin_write_real_json(self, workspace):
        cli = _resolve_cli("cli-anything-afm")
        cfg = str(workspace["cfg"])
        folder = str(workspace["root"])
        env_args = ["--json", "--config-dir", cfg]
        subprocess.run(cli + env_args + ["project", "new"], check=True, capture_output=True, text=True)
        created = subprocess.run(
            cli + env_args + ["wg", "create", "--name", "Focus"],
            check=True,
            capture_output=True,
            text=True,
        )
        created_data = json.loads(created.stdout)["data"]["created"]
        subprocess.run(
            cli + env_args + ["wg", "add-member", created_data["id"], folder],
            check=True,
            capture_output=True,
            text=True,
        )
        subprocess.run(
            cli + env_args + ["pin", "add", folder],
            check=True,
            capture_output=True,
            text=True,
        )
        raw = json.loads((workspace["cfg"] / "work-groups.json").read_text(encoding="utf-8"))
        assert any(group["name"] == "Focus" for group in raw["workGroups"])
        assert raw["pinnedTabs"]
        assert raw["pinnedTabs"][0]["stripIndex"] == 0
        print(f"\n  STORE: {workspace['cfg'] / 'work-groups.json'} ({(workspace['cfg'] / 'work-groups.json').stat().st_size} bytes)")

    def test_export_snapshot_real_file(self, workspace):
        session = Session()
        session.bind(str(workspace["cfg"]))
        out = workspace["tmp"] / "scene.json"
        result = render(session, str(out), overwrite=True)
        assert os.path.exists(result["output"])
        assert result["file_size"] > 0
        payload = json.loads(out.read_text(encoding="utf-8"))
        assert "favorites" in payload
        print(f"\n  SNAPSHOT: {out} ({result['file_size']:,} bytes)")


class TestCLISubprocess:
    CLI_BASE = _resolve_cli("cli-anything-afm")

    def _run(self, args, check=True):
        return subprocess.run(
            self.CLI_BASE + args,
            capture_output=True,
            text=True,
            check=check,
        )

    def test_help(self):
        result = self._run(["--help"])
        assert result.returncode == 0
        assert "nav" in result.stdout
        assert "wg" in result.stdout
        assert "pin" in result.stdout

    def test_nav_list_json(self, workspace):
        result = self._run(
            ["--json", "--config-dir", str(workspace["cfg"]), "nav", "list", str(workspace["root"])]
        )
        assert result.returncode == 0
        payload = json.loads(result.stdout)
        assert payload["ok"] is True
        names = [entry["name"] for entry in payload["data"]["entries"]]
        assert "visible.txt" in names

    def test_status_json(self, workspace):
        result = self._run(["--json", "--config-dir", str(workspace["cfg"]), "status"])
        payload = json.loads(result.stdout)
        assert payload["ok"] is True
        assert payload["data"]["backend"]["headless"] is True

    def test_workflow_open_pin(self, workspace):
        cfg = str(workspace["cfg"])
        folder = str(workspace["root"])
        self._run(["--json", "--config-dir", cfg, "project", "new"])
        self._run(["--json", "--config-dir", cfg, "nav", "open", folder])
        self._run(["--json", "--config-dir", cfg, "wg", "create", "--name", "Scene"])
        listed = self._run(["--json", "--config-dir", cfg, "wg", "list"])
        groups = json.loads(listed.stdout)["data"]["workGroups"]
        scene = next(group for group in groups if group["name"] == "Scene")
        self._run(["--json", "--config-dir", cfg, "wg", "add-member", scene["id"], folder])
        self._run(["--json", "--config-dir", cfg, "pin", "add", folder])
        pins = json.loads(self._run(["--json", "--config-dir", cfg, "pin", "list"]).stdout)["data"]
        assert pins
        print(f"\n  WORKFLOW pins={pins}")
