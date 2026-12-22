// SPDX-License-Identifier: GPL-3.0-or-later
//! 扩展的 Python 依赖（ADR 0037 §4）——两种落点，随包优先。
//!
//! 1. **随包分发**（首选）：打包时 `pip install --target <pack>/deps`，依赖作为 pack
//!    内容随 zip 走，安装后**不需要任何网络**。运行时只需把 `deps` 前置/追加到
//!    `PYTHONPATH`，因此它必须是纯目录而不是 venv：venv 的 `pyvenv.cfg` 与
//!    `Scripts/*.exe` 会写死构建机的绝对路径，挪到别的目录/机器就失效；
//!    `--target` 装的 site-packages 目录是天然可重定位的。
//!    带 `cpXY` 标签的原生模块必须与解释器 ABI 一致（ADR 0044）；对不上时不得短路。
//! 2. **本机现装**（兜底）：包里没带 `deps`，或随包原生 ABI 与当前解释器不匹配
//!    且包内仍有 requirements 时，用解析到的解释器建 `<pack>/.venv` 并
//!    `pip install -r`。用于开发期的 pack、或目标机 Python 新于官方 wheel 的场合。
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
///
/// 已建 `.venv` 时返回 `None`：venv 档的 site-packages 才是权威，再把随包
/// `deps` 加进去会把错 ABI 的原生模块重新暴露给解释器。
pub fn pack_pythonpath(pack_dir: &Path) -> Option<PathBuf> {
    if pack_venv_python(pack_dir).is_file() {
        return None;
    }
    has_bundled_deps(pack_dir).then(|| bundled_deps_dir(pack_dir))
}

/// 从原生扩展文件名解析 CPython ABI 标签。
///
/// Windows wheel：`cp312` → `(3, 12)`，`cp39` → `(3, 9)`。
/// Unix wheel：`cpython-312` → `(3, 12)`。
pub fn parse_native_abi_tag(file_name: &str) -> Option<(u32, u32)> {
    if let Some(rest) = file_name.split("cpython-").nth(1) {
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.len() >= 2 {
            let major = digits[0..1].parse().ok()?;
            let minor = digits[1..].parse().ok()?;
            return Some((major, minor));
        }
    }
    let bytes = file_name.as_bytes();
    let mut i = 0;
    while i + 3 < bytes.len() {
        if bytes[i] == b'c' && bytes[i + 1] == b'p' && bytes[i + 2].is_ascii_digit() {
            let mut j = i + 2;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            let digits = &file_name[i + 2..j];
            if digits.len() >= 2 {
                let major = digits[0..1].parse().ok()?;
                let minor = digits[1..].parse().ok()?;
                return Some((major, minor));
            }
        }
        i += 1;
    }
    None
}

fn walk_native_modules(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk_native_modules(&path, out);
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.ends_with(".pyd") || name.ends_with(".so") {
            out.push(path);
        }
    }
}

/// 随包依赖里带 `cpXY` 标签的原生模块所要求的唯一 ABI。
///
/// - 没有 `deps/` 或没有任何带标签原生模块 → `Ok(None)`（纯 Python 依赖）。
/// - 全部标签一致 → `Ok(Some((major, minor)))`。
/// - 同一包混入多个 ABI → `Err`（损坏包，拒绝加载）。
pub fn bundled_native_abi(pack_dir: &Path) -> Result<Option<(u32, u32)>, String> {
    if !has_bundled_deps(pack_dir) {
        return Ok(None);
    }
    let mut modules = Vec::new();
    walk_native_modules(&bundled_deps_dir(pack_dir), &mut modules);
    let mut found: Option<(u32, u32)> = None;
    for path in modules {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(abi) = parse_native_abi_tag(name) else {
            continue;
        };
        match found {
            None => found = Some(abi),
            Some(prev) if prev != abi => {
                return Err(format!(
                    "bundled deps mix native ABIs cp{}{} and cp{}{} ({})",
                    prev.0,
                    prev.1,
                    abi.0,
                    abi.1,
                    path.display()
                ));
            }
            Some(_) => {}
        }
    }
    Ok(found)
}

fn interpreter_abi(interpreter: &str) -> Option<(u32, u32)> {
    crate::extension_host::engines::probe_python_version(interpreter)
        .map(|v| (v.major, v.minor))
}

fn bundled_deps_match_interpreter(pack_dir: &Path, interpreter: &str) -> Result<bool, String> {
    let Some(required) = bundled_native_abi(pack_dir)? else {
        return Ok(true);
    };
    let Some(got) = interpreter_abi(interpreter) else {
        return Err(format!(
            "cannot probe Python version of '{interpreter}' to match bundled ABI cp{}{}",
            required.0, required.1
        ));
    };
    Ok(got == required)
}

fn pack_engines(pack_dir: &Path) -> crate::extension_host::types_v2::Engines {
    let Ok(text) = std::fs::read_to_string(pack_dir.join("pack.json")) else {
        return Default::default();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Default::default();
    };
    let python = value
        .get("engines")
        .and_then(|e| e.get("python"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    crate::extension_host::types_v2::Engines {
        python,
        ..Default::default()
    }
}

/// 为该 pack 解析实际使用的平台解释器（ADR 0044）。
///
/// 优先选同时满足 `engines.python` 与随包原生 ABI 的候选；若只有 ABI 不匹配
/// 但源码范围满足的解释器，仍返回它，由 [`ensure_pack_venv`] 改建本机 venv。
pub fn resolve_pack_python(pack_dir: &Path) -> Result<String, String> {
    resolve_pack_python_with(
        pack_dir,
        &crate::platform::python_commands(),
        crate::extension_host::engines::probe_python_version,
    )
}

pub fn resolve_pack_python_with<F>(
    pack_dir: &Path,
    candidates: &[String],
    probe: F,
) -> Result<String, String>
where
    F: Fn(&str) -> Option<crate::extension_host::engines::Version>,
{
    let engines = pack_engines(pack_dir);
    let required_abi = bundled_native_abi(pack_dir)?;
    let range = match engines.python.as_deref() {
        Some(spec) => Some(crate::extension_host::engines::VersionRange::parse(spec)?),
        None => None,
    };

    let mut engines_ok = Vec::new();
    let mut tried = Vec::new();
    for candidate in candidates {
        match probe(candidate) {
            Some(version) if range.as_ref().is_none_or(|r| r.satisfies(version)) => {
                if required_abi.is_none_or(|abi| (version.major, version.minor) == abi) {
                    return Ok(candidate.clone());
                }
                engines_ok.push(candidate.clone());
                tried.push(format!(
                    "{candidate} ({}.{}, ABI mismatch)",
                    version.major, version.minor
                ));
            }
            Some(version) => tried.push(format!(
                "{candidate} ({}.{})",
                version.major, version.minor
            )),
            None => tried.push(format!("{candidate} (unavailable)")),
        }
    }

    // 源码范围满足但 ABI 对不上：交给 venv 兜底，而不是把错 wheel 塞给解释器。
    if let Some(fallback) = engines_ok.into_iter().next() {
        if requirements_file(pack_dir).is_some() {
            return Ok(fallback);
        }
        let abi = required_abi.unwrap_or((0, 0));
        return Err(format!(
            "bundled deps require CPython {}.{}, no matching interpreter, and pack has no requirements to rebuild; tried: {}",
            abi.0,
            abi.1,
            tried.join(", ")
        ));
    }

    crate::extension_host::engines::resolve_python_with(&engines, candidates, probe).map_err(|err| {
        if tried.is_empty() {
            err
        } else {
            format!("{err}; abi-aware tried: {}", tried.join(", "))
        }
    })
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
/// - **已有 `.venv`** → 走 venv 档（ADR 0044：本机现装依赖优先于错 ABI 的随包 wheel）。
/// - **包内已带且 ABI 匹配的 `deps/`** → 直接可用，一条命令都不跑（离线安装的主路径）。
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
    let venv_ready = pack_venv_python(pack_dir).is_file();
    if has_bundled_deps(pack_dir) && !venv_ready {
        if bundled_deps_match_interpreter(pack_dir, interpreter)? {
            return Ok(Some(Provisioned {
                python: PathBuf::from(interpreter),
                reused: true,
                pythonpath: Some(bundled_deps_dir(pack_dir)),
            }));
        }
        if requirements_file(pack_dir).is_none() {
            let abi = bundled_native_abi(pack_dir)?.unwrap_or((0, 0));
            let got = interpreter_abi(interpreter)
                .map(|(a, b)| format!("{a}.{b}"))
                .unwrap_or_else(|| "unknown".to_string());
            return Err(format!(
                "bundled deps require CPython {}.{}, interpreter '{interpreter}' is {got}, and pack has no requirements to rebuild",
                abi.0, abi.1
            ));
        }
        // ABI 不匹配但有 requirements：丢掉随包原生模块，改走本机 venv。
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

/// 生产实现：先按包解析解释器（engines + 随包 ABI），再决定随包依赖或 venv。
///
/// 即使包没有 requirements / deps，也要先解析解释器：Python 不满足
/// `engines.python` 时拒绝启动，而不是把 sidecar 交给过旧或缺失的平台 Python。
/// 已有 venv 时沿用 stamp 里记下的解释器字符串，避免升级后摘要对不上而离线重装。
pub fn ensure_pack_venv(pack_dir: &Path) -> Result<Option<Provisioned>, String> {
    let interpreter = if pack_venv_python(pack_dir).is_file() {
        stamp_interpreter(pack_dir).unwrap_or_else(|| {
            resolve_pack_python(pack_dir)
                .unwrap_or_else(|_| crate::platform::python_command().to_string())
        })
    } else {
        resolve_pack_python(pack_dir)?
    };
    ensure_pack_venv_with(pack_dir, &interpreter, |exe, args| {
        run_captured(exe, args, pack_dir)
    })
}

fn stamp_interpreter(pack_dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(stamp_path(pack_dir)).ok()?;
    let mut parts = text.trim().splitn(3, '|');
    let _status = parts.next()?;
    let _sha = parts.next()?;
    let interpreter = parts.next()?.trim();
    (!interpreter.is_empty()).then(|| interpreter.to_string())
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
        let _ = ensure_pack_venv_with(tmp.path(), "python", |_exe, args| {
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

    fn host_python_abi() -> (u32, u32) {
        interpreter_abi("python")
            .or_else(|| interpreter_abi("python3"))
            .unwrap_or((3, 12))
    }

    fn write_tagged_pyd(pack: &Path, abi: (u32, u32)) {
        let deps = bundled_deps_dir(pack);
        std::fs::create_dir_all(&deps).unwrap();
        let name = format!("_native.cp{}{}-win_amd64.pyd", abi.0, abi.1);
        std::fs::write(deps.join(name), b"fake").unwrap();
    }

    #[test]
    fn parse_native_abi_tag_reads_windows_and_unix_wheels() {
        assert_eq!(
            parse_native_abi_tag("_pydantic_core.cp312-win_amd64.pyd"),
            Some((3, 12))
        );
        assert_eq!(parse_native_abi_tag("_cffi_backend.cp39-win_amd64.pyd"), Some((3, 9)));
        assert_eq!(
            parse_native_abi_tag("rpds.cpython-314-x86_64-linux-gnu.so"),
            Some((3, 14))
        );
        assert_eq!(parse_native_abi_tag("pywintypes312.dll"), None);
        assert_eq!(parse_native_abi_tag("untagged.pyd"), None);
    }

    #[test]
    fn bundled_native_abi_rejects_mixed_tags() {
        let tmp = tempfile::tempdir().unwrap();
        let deps = bundled_deps_dir(tmp.path());
        std::fs::create_dir_all(&deps).unwrap();
        std::fs::write(deps.join("a.cp312-win_amd64.pyd"), b"a").unwrap();
        std::fs::write(deps.join("b.cp314-win_amd64.pyd"), b"b").unwrap();
        let err = bundled_native_abi(tmp.path()).unwrap_err();
        assert!(err.contains("mix native ABIs"), "{err}");
    }

    #[test]
    fn matching_bundled_abi_still_short_circuits() {
        let tmp = pack_with_requirements("fastapi==0.110.0\n");
        let host = host_python_abi();
        write_tagged_pyd(tmp.path(), host);
        let calls = RefCell::new(Vec::new());
        let interpreter = if interpreter_abi("python").is_some() {
            "python"
        } else {
            "python3"
        };
        let got = ensure_pack_venv_with(tmp.path(), interpreter, |exe, args| {
            calls.borrow_mut().push(format!("{exe} {}", args.join(" ")));
            Ok(())
        })
        .unwrap()
        .expect("matching bundled ABI");
        assert!(calls.borrow().is_empty(), "{:?}", calls.borrow());
        assert!(got.reused);
        assert!(got.pythonpath.is_some());
    }

    #[test]
    fn mismatched_bundled_abi_falls_back_to_venv_when_requirements_exist() {
        if interpreter_abi("python").is_none() && interpreter_abi("python3").is_none() {
            return;
        }
        let tmp = pack_with_requirements("fastapi==0.110.0\n");
        let pack = tmp.path();
        let host = host_python_abi();
        let other = if host == (3, 12) { (3, 14) } else { (3, 12) };
        write_tagged_pyd(pack, other);
        let python = pack_venv_python(pack);
        let calls = RefCell::new(Vec::new());
        let interpreter = if interpreter_abi("python").is_some() {
            "python"
        } else {
            "python3"
        };
        let got = ensure_pack_venv_with(pack, interpreter, |_exe, args| {
            calls.borrow_mut().push(args.join(" "));
            if args.get(1).map(String::as_str) == Some("venv") {
                std::fs::create_dir_all(python.parent().unwrap()).unwrap();
                std::fs::write(&python, "fake-python").unwrap();
            }
            Ok(())
        })
        .unwrap()
        .expect("mismatch + requirements → venv");
        assert!(!got.reused);
        assert!(got.pythonpath.is_none());
        assert!(calls.borrow().iter().any(|c| c.contains("venv")), "{:?}", calls.borrow());
        assert!(pack_pythonpath(pack).is_none(), "venv 建成后不得再暴露随包 deps");
    }

    #[test]
    fn mismatched_bundled_abi_without_requirements_is_an_error() {
        if interpreter_abi("python").is_none() && interpreter_abi("python3").is_none() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let host = host_python_abi();
        let other = if host == (3, 12) { (3, 14) } else { (3, 12) };
        write_tagged_pyd(tmp.path(), other);
        let interpreter = if interpreter_abi("python").is_some() {
            "python"
        } else {
            "python3"
        };
        let err = ensure_pack_venv_with(tmp.path(), interpreter, |_exe, _args| Ok(())).unwrap_err();
        assert!(err.contains("bundled deps require CPython"), "{err}");
        assert!(err.contains("no requirements"), "{err}");
    }

    #[test]
    fn existing_venv_wins_over_bundled_deps() {
        let tmp = pack_with_requirements("fastapi==0.110.0\n");
        let pack = tmp.path();
        write_tagged_pyd(pack, (3, 12));
        let python = pack_venv_python(pack);
        std::fs::create_dir_all(python.parent().unwrap()).unwrap();
        std::fs::write(&python, "fake-python").unwrap();
        // stamp 不匹配 → 复用已有 venv 解释器，但会再跑 pip；关键是不得走随包短路。
        let calls = RefCell::new(Vec::new());
        let got = ensure_pack_venv_with(pack, "python", |_exe, args| {
            calls.borrow_mut().push(args.join(" "));
            Ok(())
        })
        .unwrap()
        .unwrap();
        assert_eq!(got.python, python);
        assert!(got.pythonpath.is_none());
        assert!(pack_pythonpath(pack).is_none());
    }

    #[test]
    fn resolve_pack_python_prefers_abi_match_then_engines_fallback() {
        let tmp = pack_with_requirements("fastapi==0.110.0\n");
        std::fs::write(
            tmp.path().join("pack.json"),
            r#"{"engines":{"python":">=3.12,<4"}}"#,
        )
        .unwrap();
        write_tagged_pyd(tmp.path(), (3, 12));
        let candidates = vec!["py314".to_string(), "py312".to_string(), "py311".to_string()];
        let probe = |cmd: &str| match cmd {
            "py314" => Some(crate::extension_host::engines::Version { major: 3, minor: 14 }),
            "py312" => Some(crate::extension_host::engines::Version { major: 3, minor: 12 }),
            "py311" => Some(crate::extension_host::engines::Version { major: 3, minor: 11 }),
            _ => None,
        };
        let found = resolve_pack_python_with(tmp.path(), &candidates, probe).unwrap();
        assert_eq!(found, "py312");

        let only_newer = vec!["py314".to_string(), "py311".to_string()];
        let fallback = resolve_pack_python_with(tmp.path(), &only_newer, probe).unwrap();
        assert_eq!(fallback, "py314", "engines 满足但 ABI 不匹配 → 交给 venv 兜底");
    }

    #[test]
    fn resolve_pack_python_refuses_when_no_interpreter_satisfies_engines() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(
            tmp.path().join("pack.json"),
            r#"{"engines":{"python":">=3.12,<4"}}"#,
        )
        .unwrap();
        let err = resolve_pack_python_with(
            tmp.path(),
            &["py311".to_string()],
            |cmd| {
                (cmd == "py311").then_some(crate::extension_host::engines::Version {
                    major: 3,
                    minor: 11,
                })
            },
        )
        .unwrap_err();
        assert!(err.contains("no platform Python"), "{err}");
    }

    #[test]
    fn resolve_pack_python_errors_on_abi_mismatch_without_requirements() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(
            tmp.path().join("pack.json"),
            r#"{"engines":{"python":">=3.12,<4"}}"#,
        )
        .unwrap();
        write_tagged_pyd(tmp.path(), (3, 12));
        let err = resolve_pack_python_with(
            tmp.path(),
            &["py314".to_string()],
            |_| Some(crate::extension_host::engines::Version { major: 3, minor: 14 }),
        )
        .unwrap_err();
        assert!(err.contains("no matching interpreter"), "{err}");
        assert!(err.contains("no requirements"), "{err}");
    }
}
