#!/usr/bin/env python3
"""A File Manager 的 CLI-Anything 入口：无界面驱动浏览、工作组与固定标签。"""

from __future__ import annotations

import json
import shlex
import sys
from typing import Any, Optional

import click

from cli_anything.afm.core import export as export_mod
from cli_anything.afm.core import favorites as favorites_mod
from cli_anything.afm.core import navigator as navigator_mod
from cli_anything.afm.core import pins as pins_mod
from cli_anything.afm.core import project as project_mod
from cli_anything.afm.core import work_groups as wg_mod
from cli_anything.afm.core.session import Session
from cli_anything.afm.utils.afm_backend import backend_status, default_config_dir
from cli_anything.afm.utils.repl_skin import ReplSkin

_session: Optional[Session] = None
_json_output = False
_repl_mode = False
_dry_run = False
_timeout: Optional[float] = None
_config_dir: Optional[str] = None


def get_session() -> Session:
    global _session
    if _session is None:
        _session = Session()
    if not _session.has_project():
        _session.bind(_config_dir or default_config_dir())
    return _session


def _json_envelope(ok: bool, command: str, data: Any = None, error: Exception | None = None) -> dict[str, Any]:
    payload: dict[str, Any] = {"ok": ok, "command": command, "data": data, "error": None}
    if error is not None:
        payload["error"] = {"type": type(error).__name__, "message": str(error)}
    return payload


def output(data: Any, message: str = "", command: str = "") -> None:
    if _json_output:
        click.echo(json.dumps(_json_envelope(True, command or "unknown", data=data), indent=2, ensure_ascii=False, default=str))
        return
    if message:
        click.echo(message)
    if isinstance(data, dict):
        click.echo(json.dumps(data, indent=2, ensure_ascii=False, default=str))
    elif isinstance(data, list):
        for item in data:
            click.echo(item if not isinstance(item, (dict, list)) else json.dumps(item, ensure_ascii=False))
    elif data is not None:
        click.echo(data)


def _emit_error(err: Exception, command: str = "unknown") -> None:
    if _json_output:
        click.echo(json.dumps(_json_envelope(False, command, data=None, error=err), ensure_ascii=False))
    else:
        click.echo(f"Error: {err}", err=True)


def handle_error(func):
    def wrapper(*args, **kwargs):
        try:
            return func(*args, **kwargs)
        except Exception as err:  # noqa: BLE001 — CLI 统一出口
            _emit_error(err, command=func.__name__)
            if not _repl_mode:
                raise SystemExit(1) from err
            return None

    wrapper.__name__ = func.__name__
    wrapper.__doc__ = func.__doc__
    return wrapper


@click.group(invoke_without_command=True)
@click.option("--json", "use_json", is_flag=True, help="以 JSON 输出，便于智能体解析")
@click.option("--config-dir", "config_dir", type=str, default=None, help="AFM 配置目录（含 work-groups.json）")
@click.option("--project", "project_path", type=str, default=None, help="CLI 会话文件路径")
@click.option("--dry-run", is_flag=True, default=False, help="执行变更但不写盘")
@click.option("--timeout", type=float, default=None, help="探测/列举超时秒数，默认 8")
@click.pass_context
def cli(ctx, use_json, config_dir, project_path, dry_run, timeout):
    """cli-anything-afm：驱动 AFM 浏览、工作组与固定标签。"""
    global _json_output, _dry_run, _timeout, _config_dir
    _json_output = use_json
    _dry_run = dry_run
    _timeout = timeout
    _config_dir = config_dir
    session = get_session()
    if project_path:
        try:
            session.load_session(project_path)
        except FileNotFoundError:
            session.project_path = project_path
            session.bind(config_dir or default_config_dir())
    if ctx.invoked_subcommand is None:
        ctx.invoke(repl)


@cli.result_callback()
def auto_save_on_exit(result, use_json, config_dir, project_path, dry_run, timeout, **kwargs):
    if _repl_mode or dry_run:
        return
    session = get_session()
    if session.has_project() and session._modified and session.project_path:
        try:
            session.save_session()
        except Exception:
            pass


@cli.command("status")
@handle_error
def status_cmd():
    """探测后端、配置目录与当前会话。"""
    session = get_session()
    data = {"backend": backend_status(), "session": session.info()}
    output(data, command="status")


@cli.group()
def project():
    """绑定 AFM 配置目录。"""


@project.command("new")
@click.option("-o", "--output", "output_path", type=str, default=None)
@handle_error
def project_new(output_path):
    session = get_session()
    data = project_mod.create_project(_config_dir or default_config_dir())
    session.bind(data["configDir"])
    if output_path:
        session.save_session(output_path)
        data["sessionPath"] = output_path
    output(data, command="project.new")


@project.command("open")
@click.option("-p", "--path", "config_path", type=str, default=None)
@handle_error
def project_open(config_path):
    session = get_session()
    data = project_mod.open_project(config_path or _config_dir or default_config_dir())
    session.bind(data["configDir"])
    output(data, command="project.open")


@project.command("info")
@handle_error
def project_info():
    session = get_session()
    output(project_mod.info_project(session.config_dir or default_config_dir()), command="project.info")


@project.command("save")
@click.argument("path", required=False)
@handle_error
def project_save(path):
    session = get_session()
    saved = project_mod.save_project(session, path or session.project_path or "afm-session.json")
    output({"path": saved}, command="project.save")


@cli.group()
def nav():
    """浏览与打开路径。"""


@nav.command("list")
@click.argument("path", required=False)
@click.option("--show-hidden", is_flag=True, default=False)
@handle_error
def nav_list(path, show_hidden):
    session = get_session()
    target = path or session.cwd or navigator_mod.default_browse_path()
    listing = navigator_mod.list_path(target, show_hidden=show_hidden, timeout=_timeout)
    session.cwd = listing.get("path")
    output(listing, command="nav.list")


@nav.command("stat")
@click.argument("path")
@handle_error
def nav_stat(path):
    output(navigator_mod.stat_path(path, timeout=_timeout), command="nav.stat")


@nav.command("probe")
@click.argument("path")
@handle_error
def nav_probe(path):
    output(navigator_mod.probe_path(path, timeout=_timeout), command="nav.probe")


@nav.command("drives")
@handle_error
def nav_drives():
    output(navigator_mod.list_drives(timeout=_timeout), command="nav.drives")


@nav.command("open")
@click.argument("path")
@click.option("--launch", is_flag=True, default=False, help="若找到桌面二进制则拉起 AFM 窗口")
@handle_error
def nav_open(path, launch):
    session = get_session()
    output(navigator_mod.open_path(session, path, launch=launch, timeout=_timeout), command="nav.open")


@cli.group("wg")
def wg():
    """工作组。"""


@wg.command("list")
@handle_error
def wg_list():
    output(wg_mod.list_groups(get_session()), command="wg.list")


@wg.command("create")
@click.option("--name", default=None)
@handle_error
def wg_create(name):
    output(wg_mod.create_group(get_session(), name=name, dry_run=_dry_run), command="wg.create")


@wg.command("rename")
@click.argument("work_group_id")
@click.option("--name", required=True)
@handle_error
def wg_rename(work_group_id, name):
    output(wg_mod.rename_group(get_session(), work_group_id, name, dry_run=_dry_run), command="wg.rename")


@wg.command("delete")
@click.argument("work_group_id")
@handle_error
def wg_delete(work_group_id):
    output(wg_mod.delete_group(get_session(), work_group_id, dry_run=_dry_run), command="wg.delete")


@wg.command("switch")
@click.argument("work_group_id")
@handle_error
def wg_switch(work_group_id):
    output(wg_mod.switch_group(get_session(), work_group_id, dry_run=_dry_run), command="wg.switch")


@wg.command("add-member")
@click.argument("work_group_id")
@click.argument("path")
@handle_error
def wg_add_member(work_group_id, path):
    output(wg_mod.add_member(get_session(), work_group_id, path, dry_run=_dry_run), command="wg.add-member")


@wg.command("remove-member")
@click.argument("work_group_id")
@click.argument("path")
@handle_error
def wg_remove_member(work_group_id, path):
    output(wg_mod.remove_member(get_session(), work_group_id, path, dry_run=_dry_run), command="wg.remove-member")


@cli.group("pin")
def pin():
    """固定标签。"""


@pin.command("list")
@handle_error
def pin_list():
    output(pins_mod.list_pins(get_session()), command="pin.list")


@pin.command("add")
@click.argument("path")
@click.option("--type", "tab_type", default="directory")
@handle_error
def pin_add(path, tab_type):
    output(pins_mod.add_pin(get_session(), path, tab_type=tab_type, dry_run=_dry_run), command="pin.add")


@pin.command("remove")
@click.argument("path")
@handle_error
def pin_remove(path):
    output(pins_mod.remove_pin(get_session(), path, dry_run=_dry_run), command="pin.remove")


@cli.group("fav")
def fav():
    """应用内收藏。"""


@fav.command("list")
@handle_error
def fav_list():
    output(favorites_mod.list_favorites(get_session()), command="fav.list")


@fav.command("add")
@click.argument("path")
@handle_error
def fav_add(path):
    output(favorites_mod.add_favorite(get_session(), path, dry_run=_dry_run), command="fav.add")


@fav.command("remove")
@click.argument("path")
@handle_error
def fav_remove(path):
    output(favorites_mod.remove_favorite(get_session(), path, dry_run=_dry_run), command="fav.remove")


@cli.group("session")
def session_group():
    """会话撤销。"""


@session_group.command("undo")
@handle_error
def session_undo():
    output(get_session().undo(), command="session.undo")


@session_group.command("redo")
@handle_error
def session_redo():
    output(get_session().redo(), command="session.redo")


@session_group.command("status")
@handle_error
def session_status():
    output(get_session().info(), command="session.status")


@cli.group("export")
def export_group():
    """导出现场快照。"""


@export_group.command("snapshot")
@click.argument("output_path")
@click.option("--overwrite", is_flag=True, default=False)
@handle_error
def export_snapshot(output_path, overwrite):
    output(
        export_mod.render(get_session(), output_path, preset="snapshot", overwrite=overwrite),
        command="export.snapshot",
    )


@cli.command("repl")
@handle_error
def repl():
    """交互模式。"""
    global _repl_mode
    _repl_mode = True
    skin = ReplSkin("afm", version="1.0.0")
    skin.print_banner()
    pt_session = skin.create_prompt_session()
    commands = {
        "status": "探测后端与会话",
        "nav list [path]": "列举目录",
        "nav open <path>": "打开路径",
        "wg list": "列出工作组",
        "pin list": "列出固定标签",
        "help": "显示帮助",
        "quit": "退出",
    }
    while True:
        try:
            line = skin.get_input(pt_session, project_name=get_session().cwd or "afm", modified=False)
        except (EOFError, KeyboardInterrupt):
            skin.print_goodbye()
            break
        text = (line or "").strip()
        if not text:
            continue
        if text in {"quit", "exit"}:
            skin.print_goodbye()
            break
        if text in {"help", "?"}:
            skin.help(commands)
            continue
        try:
            args = shlex.split(text)
        except ValueError as err:
            skin.error(str(err))
            continue
        try:
            cli.main(args=args, standalone_mode=False)
        except SystemExit:
            pass
        except Exception as err:  # noqa: BLE001
            skin.error(str(err))


def main() -> None:
    cli(standalone_mode=True)


if __name__ == "__main__":
    main()
