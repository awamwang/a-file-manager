// SPDX-License-Identifier: GPL-3.0-or-later
//! 扩展的 Python 依赖（ADR 0037 §4）——两种落点，随包优先。
//!
//! 1. **随包分发**（首选）：打包时 `pip install --target <pack>/deps`，依赖作为 pack
//!    内容随 zip 走，安装后**不需要任何网络**。运行时只需把 `deps` 前置/追加到
//!    `PYTHONPATH`，因此它必须是纯目录而不是 venv：venv 的 `pyvenv.cfg` 与
//!    `Scripts/*.exe` 会写死构建机的绝对路径，挪到别的目录/机器就失效；
//!    `--target` 装的 site-packages 目录是天然可重定位的。
//! 2. **本机现装**（兜底）：包里没带 `deps` 时，才用平台解释器建 `<pack>/.venv`
//!    并 `pip install -r`。用于开发期的 pack、或发布包不想背依赖体积的场合。
//!
//! 为什么依赖要按扩展隔离：三个 `service` 扩展各有依赖树（fastapi / httpx / …），
//! 装进同一份解释器版本冲突不可控，卸载还会污染全局环境。
//!
//! 失败语义：**不静默降级**。pip 失败时返回带 stderr 尾部的错误，并把失败也写进
//! stamp，避免健康轮询每 20s 重跑一次几分钟的 pip。

use std::path::{Path, PathBuf};
use std::process::Command;

/// pip 子进程强制 Python UTF-8 模式。pip 对无 BOM / 无 PEP 263 声明的
/// requirements 文件按系统区域解码（中文 Windows = cp936），包内 UTF-8 注释会
/// 触发 `UnicodeDecodeError: 'gbk' codec can't decode ...`（见 pip
/// `_internal/utils/encoding.py::auto_decode`）。置 `PYTHONUTF8=1` 后
/// `locale.getpreferredencoding()` 返回 utf-8，任意 pack 的 requirements 都能读。
pub const PIP_UTF8_ENV: (&str, &str) = ("PYTHONUTF8", "1");

/// 随包分发的依赖目录（`pip install --target deps` 的产物，相对 pack 根）。
pub const BUNDLED_DEPS_DIR: &str = "deps";
/// 本机现装依赖环境的目录名（相对 pack 根）。
pub const VENV_DIR: &str = ".venv";
/// 依赖状态 stamp：`ok|<requirements sha>|<interpreter>` 或 `err|<sha>|<interpreter>`。
const STAMP_FILE: &str = ".afm-deps";
/// 依赖声明文件的寻找顺序（都是 pip `-r` 能吃下的格式）。
/// 故意不收 `pyproject.toml`：那需要 `pip install .`（要构建后端），语义不同。
const REQUIREMENT_FILES: [&str; 2] = ["requirements.txt", "requirements.lock"];

/// venv 内的解释器路径（Windows `Scripts/python.exe`，其余 `bin/python`）。
pub fn venv_python_in(venv_dir: &Path) -> PathBuf {
    if cfg!(windows) {
        venv_dir.join("Scripts").join("python.exe")
    } else {
        venv_dir.join("bin").join("python")
    }
}

/// 某扩展的 venv 解释器路径（**不判断存在性**，调用方自行 `exists()`）。
pub fn pack_venv_python(pack_dir: &Path) -> PathBuf {
    venv_python_in(&pack_dir.join(VENV_DIR))
}

/// 随包依赖目录（**不判断存在性**）。
pub fn bundled_deps_dir(pack_dir: &Path) -> PathBuf {
    pack_dir.join(BUNDLED_DEPS_DIR)
}

/// 随包依赖是否就绪：目录存在且至少有一个条目。
///
/// 只看目录本身，不看 `requirements.txt`——发布包里不必带依赖声明（依赖已经是
/// 目录内容），开发包里则可能两者都有，此时以随包为准。
pub fn has_bundled_deps(pack_dir: &Path) -> bool {
    let dir = bundled_deps_dir(pack_dir);
    match std::fs::read_dir(&dir) {
        Ok(mut entries) => entries.next().is_some(),
        Err(_) => false,
    }
}

/// 该扩展运行时要额外加入 `PYTHONPATH` 的目录（随包依赖），没有则 `None`。
pub fn pack_pythonpath(pack_dir: &Path) -> Option<PathBuf> {
    has_bundled_deps(pack_dir).then(|| bundled_deps_dir(pack_dir))
}

fn requirements_file(pack_dir: &Path) -> Option<PathBuf> {
    REQUIREMENT_FILES
        .iter()
        .map(|name| pack_dir.join(name))
        .find(|path| path.is_file())
}

fn stamp_path(pack_dir: &Path) -> PathBuf {
    pack_dir.join(STAMP_FILE)
}

/// 一次依赖准备的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Provisioned {
    /// 可直接当 sidecar / 插件进程 argv0 的解释器。
    ///
    /// 随包依赖时为调用方传入的平台解释器（依赖靠 `pythonpath` 提供）；
    /// 自建 venv 时为 venv 内的解释器。
    pub python: PathBuf,
    /// 是否命中缓存/随包依赖（true = 本次没有跑 pip）。
    pub reused: bool,
    /// 需要额外加入 `PYTHONPATH` 的目录（仅随包依赖时有值）。
    pub pythonpath: Option<PathBuf>,
}

/// 准备扩展依赖环境；`run(exe, args)` 注入执行器，单测可离线。
///
/// - **包内已带 `deps/`** → 直接可用，一条命令都不跑（离线安装的主路径）。
/// - 没有 `requirements.txt` / `requirements.lock` → `Ok(None)`（依赖由共享解释器负责）。
/// - stamp 命中且 venv 解释器在 → `Ok(Some { reused: true })`。
/// - 否则建 venv（已存在则复用）并 `pip install -r`，成功后写 stamp。
/// - 上次同摘要失败过 → 直接返回错误，不重跑 pip。
pub fn ensure_pack_venv_with<F>(
    pack_dir: &Path,
    interpreter: &str,
    mut run: F,
) -> Result<Option<Provisioned>, String>
where
    F: FnMut(&str, &[String]) -> Result<(), String>,
{
    if let Some(pythonpath) = pack_pythonpath(pack_dir) {
        return Ok(Some(Provisioned {
            python: PathBuf::from(interpreter),
            reused: true,
            pythonpath: Some(pythonpath),
        }));
    }
    let Some(req) = requirements_file(pack_dir) else {
        return Ok(None);
    };
    let sha = crate::managed_dependency::store::file_sha256(&req)?;
    let python = pack_venv_python(pack_dir);
    let stamp = stamp_path(pack_dir);
    let stamp_ok = format!("ok|{sha}|{interpreter}");
    let stamp_err = format!("err|{sha}|{interpreter}");
    let previous = std::fs::read_to_string(&stamp)
        .ok()
        .map(|s| s.trim().to_string());

    if python.is_file() {
        match previous.as_deref() {
            Some(prev) if prev == stamp_ok => {
                return Ok(Some(Provisioned {
                    python,
                    reused: true,
                    pythonpath: None,
                }));
            }
            Some(prev) if prev == stamp_err => {
                return Err(format!(
                    "pack dependencies previously failed to install ({}) — fix the error or remove {} and retry",
                    stamp.display(),
                    req.file_name().unwrap_or_default().to_string_lossy()
                ));
            }
            _ => {}
        }
    }

    let venv_dir = pack_dir.join(VENV_DIR);
    if !python.is_file() {
        run(
            interpreter,
            &[
                "-m".to_string(),
                "venv".to_string(),
                venv_dir.to_string_lossy().into_owned(),
            ],
        )?;
        if !python.is_file() {
            return Err(format!(
                "`{interpreter} -m venv` did not produce {}",
                python.display()
            ));
        }
    }

    let install_args = vec![
        "-m".to_string(),
        "pip".to_string(),
        "install".to_string(),
        "--disable-pip-version-check".to_string(),
        "-r".to_string(),
        req.to_string_lossy().into_owned(),
    ];
    let py = python.to_string_lossy().into_owned();
    if let Err(err) = run(&py, &install_args) {
        // 失败也落 stamp：健康轮询会反复重试，不能让每次重试都跑一遍 pip。
        let _ = std::fs::write(&stamp, format!("{stamp_err}\n"));
        return Err(err);
    }
    std::fs::write(&stamp, format!("{stamp_ok}\n"))
        .map_err(|err| format!("write deps stamp {}: {err}", stamp.display()))?;
    Ok(Some(Provisioned {
        python,
        reused: false,
        pythonpath: None,
    }))
}

/// 生产实现：随包依赖直接可用；否则用平台解释器建 venv 并装依赖。
pub fn ensure_pack_venv(pack_dir: &Path) -> Result<Option<Provisioned>, String> {
    let interpreter = crate::platform::python_command();
    ensure_pack_venv_with(pack_dir, interpreter, |exe, args| {
        run_captured(exe, args, pack_dir)
    })
}

/// venv / pip 子进程的 `Command`：不闪控制台 + 强制 UTF-8 模式（`PIP_UTF8_ENV`）。
fn pip_runner_command(exe: &str) -> Command {
    let mut cmd = crate::win_process::command(exe);
    cmd.env(PIP_UTF8_ENV.0, PIP_UTF8_ENV.1);
    cmd
}

fn run_captured(exe: &str, args: &[String], cwd: &Path) -> Result<(), String> {
    let output = pip_runner_command(exe)
        .args(args)
        .current_dir(cwd)
        .output()
        .map_err(|err| format!("Failed to run '{exe}' (cwd {}): {err}", cwd.display()))?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let tail: String = stderr
        .trim()
        .lines()
        .chain(stdout.trim().lines())
        .rev()
        .take(8)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join("\n");
    Err(format!(
        "'{exe} {}' exited with {}: {}",
        args.join(" "),
        output.status,
        if tail.is_empty() { "<no output>" } else { &tail }
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::ffi::OsStr;

    #[test]
    fn pip_runner_forces_python_utf8_mode() {
        // pip 在无 BOM / 无编码声明时按系统区域解码 requirements（中文 Windows =
        // cp936）；含 UTF-8 注释的文件必须靠 PYTHONUTF8=1 才能被 pip 读入。
        let cmd = pip_runner_command("python");
        let envs: Vec<(&OsStr, Option<&OsStr>)> = cmd.get_envs().collect();
        assert!(
            envs.contains(&(OsStr::new(PIP_UTF8_ENV.0), Some(OsStr::new(PIP_UTF8_ENV.1)))),
            "pip runner env missing PYTHONUTF8=1: {envs:?}"
        );
    }

    fn pack_with_requirements(body: &str) -> tempfile::TempDir {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("requirements.txt"), body).unwrap();
        tmp
    }

    #[test]
    fn venv_python_path_matches_platform_layout() {
        let py = pack_venv_python(Path::new("/tmp/pack"));
        if cfg!(windows) {
            assert!(py.ends_with("Scripts/python.exe"), "{}", py.display());
        } else {
            assert!(py.ends_with("bin/python"), "{}", py.display());
        }
        assert!(py.starts_with(Path::new("/tmp/pack").join(VENV_DIR)));
    }

    #[test]
    fn bundled_deps_skip_every_command_even_with_requirements_present() {
        // 发布包的主路径：依赖已经是 pack 内容，安装后不得再联网装任何东西。
        let tmp = pack_with_requirements("fastapi==0.110.0\n");
        let pack = tmp.path();
        let deps = bundled_deps_dir(pack);
        std::fs::create_dir_all(deps.join("fastapi")).unwrap();
        std::fs::write(deps.join("fastapi/__init__.py"), "").unwrap();

        let calls = RefCell::new(Vec::new());
        let got = ensure_pack_venv_with(pack, "python", |exe, args| {
            calls.borrow_mut().push(format!("{exe} {}", args.join(" ")));
            Ok(())
        })
        .unwrap()
        .expect("bundled deps → Some");

        assert!(calls.borrow().is_empty(), "{:?}", calls.borrow());
        assert!(got.reused, "bundled deps must report reuse");
        assert_eq!(got.pythonpath.as_deref(), Some(deps.as_path()));
        assert_eq!(got.python, PathBuf::from("python"));
        // 没有因此建出 venv：随包依赖就是全部。
        assert!(!pack_venv_python(pack).exists());
    }

    #[test]
    fn empty_bundled_deps_dir_is_not_treated_as_ready() {
        // 空目录（例如打包时 pip 静默失败）不能被当成「依赖已就绪」。
        let tmp = pack_with_requirements("fastapi==0.110.0\n");
        std::fs::create_dir_all(bundled_deps_dir(tmp.path())).unwrap();
        assert!(!has_bundled_deps(tmp.path()));
        assert!(pack_pythonpath(tmp.path()).is_none());

        let calls = RefCell::new(Vec::new());
        let got = ensure_pack_venv_with(tmp.path(), "python", |_exe, args| {
            calls.borrow_mut().push(args.join(" "));
            Ok(())
        });
        // 没有真解释器可建 venv，这里只断言它没有走 bundled 短路分支。
        assert!(got.is_err(), "{got:?}");
        assert!(!calls.borrow().is_empty());
    }

    #[test]
    fn no_requirements_means_no_venv_and_no_runner_calls() {
        let tmp = tempfile::tempdir().unwrap();
        let calls = RefCell::new(Vec::new());
        let got = ensure_pack_venv_with(tmp.path(), "python", |exe, args| {
            calls.borrow_mut().push(format!("{exe} {}", args.join(" ")));
            Ok(())
        })
        .unwrap();
        assert!(got.is_none());
        assert!(calls.borrow().is_empty(), "{:?}", calls.borrow());
        assert!(!pack_venv_python(tmp.path()).exists());
    }

    #[test]
    fn creates_venv_installs_then_reuses_on_same_requirements() {
        let tmp = pack_with_requirements("fastapi==0.110.0\n");
        let pack = tmp.path();
        let python = pack_venv_python(pack);
        let calls = RefCell::new(Vec::new());

        let mut run = |exe: &str, args: &[String]| {
            calls
                .borrow_mut()
                .push(format!("{exe} {}", args.join(" ")));
            // 模拟 `-m venv`：真的把解释器文件放出来，后续分支才走得到 pip。
            if args.get(1).map(String::as_str) == Some("venv") {
                std::fs::create_dir_all(python.parent().unwrap()).unwrap();
                std::fs::write(&python, "fake-python").unwrap();
            }
            Ok(())
        };

        let first = ensure_pack_venv_with(pack, "python", &mut run)
            .unwrap()
            .expect("requirements present → Some");
        assert!(!first.reused);
        assert_eq!(first.python, python);
        let calls_after_first = calls.borrow().len();
        assert_eq!(calls_after_first, 2, "{:?}", calls.borrow());
        assert!(calls.borrow()[0].contains("-m venv"));
        assert!(calls.borrow()[1].contains("pip install"));
        assert!(calls.borrow()[1].ends_with("requirements.txt"));

        // 同一摘要 + venv 在 → 不再跑任何命令。
        let second = ensure_pack_venv_with(pack, "python", &mut run)
            .unwrap()
            .unwrap();
        assert!(second.reused);
        assert_eq!(calls.borrow().len(), calls_after_first);
    }

    #[test]
    fn reuses_existing_venv_but_reinstalls_when_requirements_change() {
        let tmp = pack_with_requirements("fastapi==0.110.0\n");
        let pack = tmp.path();
        let python = pack_venv_python(pack);
        std::fs::create_dir_all(python.parent().unwrap()).unwrap();
        std::fs::write(&python, "fake-python").unwrap();

        let calls = RefCell::new(Vec::new());
        let mut run = |_exe: &str, args: &[String]| {
            calls.borrow_mut().push(args.join(" "));
            Ok(())
        };

        ensure_pack_venv_with(pack, "python", &mut run).unwrap().unwrap();
        // venv 已存在 → 只装依赖，不重建环境。
        assert_eq!(calls.borrow().len(), 1, "{:?}", calls.borrow());
        assert!(calls.borrow()[0].starts_with("-m pip install"));

        std::fs::write(pack.join("requirements.txt"), "fastapi==0.111.0\n").unwrap();
        let again = ensure_pack_venv_with(pack, "python", &mut run)
            .unwrap()
            .unwrap();
        assert!(!again.reused);
        assert_eq!(calls.borrow().len(), 2, "{:?}", calls.borrow());
    }

    #[test]
    fn caches_failure_so_health_retries_do_not_rerun_pip() {
        let tmp = pack_with_requirements("fastapi==0.110.0\n");
        let pack = tmp.path();
        let python = pack_venv_python(pack);
        let attempts = RefCell::new(0);

        let mut failing = |_exe: &str, args: &[String]| {
            if args.get(1).map(String::as_str) == Some("venv") {
                std::fs::create_dir_all(python.parent().unwrap()).unwrap();
                std::fs::write(&python, "fake-python").unwrap();
                return Ok(());
            }
            *attempts.borrow_mut() += 1;
            Err("ERROR: No matching distribution found for fastapi".to_string())
        };

        let err = ensure_pack_venv_with(pack, "python", &mut failing).unwrap_err();
        assert!(err.contains("No matching distribution"), "{err}");
        assert_eq!(*attempts.borrow(), 1);

        // 第二次（模拟健康轮询）直接报「上次失败」，不再跑 pip。
        let err = ensure_pack_venv_with(pack, "python", &mut failing).unwrap_err();
        assert!(err.contains("previously failed"), "{err}");
        assert_eq!(*attempts.borrow(), 1);
    }

    #[test]
    fn requirements_lock_is_accepted_as_fallback() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("requirements.lock"), "fastapi==0.110.0\n").unwrap();
        let python = pack_venv_python(tmp.path());
        let calls = RefCell::new(Vec::new());
        ensure_pack_venv_with(tmp.path(), "python", |_exe, args| {
            calls.borrow_mut().push(args.join(" "));
            if args.get(1).map(String::as_str) == Some("venv") {
                std::fs::create_dir_all(python.parent().unwrap()).unwrap();
                std::fs::write(&python, "fake-python").unwrap();
            }
            Ok(())
        })
        .unwrap()
        .unwrap();
        assert!(calls.borrow()[1].ends_with("requirements.lock"), "{:?}", calls.borrow());
    }
}
