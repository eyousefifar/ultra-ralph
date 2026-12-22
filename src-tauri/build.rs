//! Tauri build script.
//!
//! In a normal `tauri dev` / `tauri build` flow, `scripts/build-engine-sidecar.ts`
//! has already produced `binaries/ultra-engine-<target-triple>` and tauri-build
//! copies it next to the app binary. Plain `cargo check` / `cargo test` in a
//! fresh checkout may run before the engine sidecar exists; tauri-build would
//! otherwise abort with `ResourcePathNotFound`. In that one case we strip
//! `bundle.externalBin` through `TAURI_CONFIG` so the Rust crate still builds
//! and tests run. No placeholder binary is created, and real packaging always
//! requires the sidecar file.

use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-changed=binaries");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=tauri.macos.conf.json");
    println!("cargo:rerun-if-changed=capabilities");

    let target = std::env::var("TARGET").expect("TARGET is set by cargo");
    println!("cargo:rustc-env=ULTRA_TARGET_TRIPLE={target}");
    let exe_suffix = if target.contains("windows") { ".exe" } else { "" };
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let sidecar = manifest_dir
        .join("binaries")
        .join(format!("ultra-engine-{target}{exe_suffix}"));

    if !sidecar.is_file() {
        let release = std::env::var("PROFILE").as_deref() == Ok("release");
        if release {
            // Never silently package an app without its engine sidecar.
            panic!(
                "sidecar {} is missing; run `bun run scripts/build-engine-sidecar.ts` before building",
                sidecar.display()
            );
        }
        if std::env::var_os("TAURI_CONFIG").is_none() {
            // JSON Merge Patch (RFC 7396): an empty array replaces externalBin.
            // Debug-only fallback so plain `cargo check` / `cargo test` work in a
            // fresh checkout before the sidecar has been compiled.
            let patch = r#"{"bundle":{"externalBin":[]}}"#;
            std::env::set_var("TAURI_CONFIG", patch);
            // generate_context! runs inside rustc, which sees cargo:rustc-env vars.
            println!("cargo:rustc-env=TAURI_CONFIG={patch}");
            println!(
                "cargo:warning=sidecar {} is missing; building without bundle.externalBin (debug only). Run `bun run scripts/build-engine-sidecar.ts` before `tauri dev` / `tauri build`.",
                sidecar.display()
            );
        }
    }

    tauri_build::try_build(tauri_build::Attributes::new()).expect("failed to run tauri-build");
}
