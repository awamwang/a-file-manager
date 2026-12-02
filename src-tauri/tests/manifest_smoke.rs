//! Link-level smoke test for the Windows test harness.
//!
//! Test exes link the full app entry graph (tray / menu / dialog code included).
//! On Windows that graph imports comctl32 v6-only exports (TaskDialogIndirect),
//! so without the Common-Controls v6 manifest injected by `build.rs` the test
//! exe itself fails to load with STATUS_ENTRYPOINT_NOT_FOUND before any test
//! runs. Reaching this test's body proves the loader resolved every import.

#[test]
fn app_entry_point_links() {
    // Take a reference without calling: run() launches the real app.
    let _entry: fn() = a_file_manager_lib::run;
}
