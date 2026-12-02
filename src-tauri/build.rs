/// 显式声明 UAC 执行级别：文件管理器始终以标准用户令牌运行（asInvoker）。
/// tauri-build 默认 manifest 只有 Common-Controls 依赖、缺 trustInfo，Windows
/// 会退回 UAC 启发式（exe 名含 setup/install 等词会误弹提权）——这里固化语义。
/// 该 manifest 由下方 `compile_for_everything` 编译成 .res 并链接进本包的
/// 每个产物（bin 与全部测试 exe，见 main 里的注释）。
/// LC-009：声明 longPathAware=true，配合系统 LongPathsEnabled 让 >260 字符
/// 长路径在传输/重命名中不再报「name too long」。
const APP_MANIFEST: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>
    </windowsSettings>
  </application>
</assembly>"#;

fn main() {
    // Icon swaps must rebuild the Windows PE resource even when only binary assets change.
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon.png");
    println!("cargo:rerun-if-changed=icons/32x32.png");
    println!("cargo:rerun-if-changed=icons/128x128.png");
    println!("cargo:rerun-if-changed=icons/128x128@2x.png");

    // APP_MANIFEST is compiled into a .res and linked into EVERY artifact of this
    // package (bin, unit/integration test exes, doctests) via
    // embed_resource::compile_for_everything → `cargo:rustc-link-arg=`.
    //
    // The manifest must reach test exes too: tauri's default features enable
    // common-controls-v6, so muda / tray-icon / rfd windows code that test exes
    // link imports TaskDialogIndirect from comctl32 v6, and a test exe without
    // this manifest dies with STATUS_ENTRYPOINT_NOT_FOUND before a single test
    // runs. Which muda codegen unit a test link drags in shifts with any
    // codegen-unit repartition, so link the manifest deterministically instead
    // of trying to prune the reference chain.
    //
    // tauri-build's own resource (icon / version info) is built WITHOUT a
    // manifest (`new_without_app_manifest`), so RT_MANIFEST ID 1 exists exactly
    // once per artifact — twice would be CVT1100 duplicate resource at link.
    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR not set");
    let manifest_path = std::path::Path::new(&out_dir).join("app.manifest");
    std::fs::write(&manifest_path, APP_MANIFEST).expect("failed to write app.manifest");
    let rc_path = std::path::Path::new(&out_dir).join("app_manifest.rc");
    // rc.exe resolves relative file names against its own working directory, not
    // the .rc's directory — pin an absolute path (forward slashes survive the
    // C preprocessor pass unescaped).
    let manifest_in_rc = manifest_path.to_string_lossy().replace('\\', "/");
    std::fs::write(&rc_path, format!("1 24 \"{manifest_in_rc}\"\n"))
        .expect("failed to write app_manifest.rc");
    embed_resource::compile_for_everything(&rc_path, embed_resource::NONE)
        .manifest_required()
        .expect("failed to embed app manifest resource");

    tauri_build::try_build(
        tauri_build::Attributes::new()
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest()),
    )
    .expect("failed to run tauri-build");
}
