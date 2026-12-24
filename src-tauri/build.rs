use std::env;
use std::fs;
use std::path::Path;
use std::time::SystemTime;

fn main() {
    prune_stale_artifacts();
    println!("cargo:rerun-if-changed=../runtime/entry.ts");
    println!("cargo:rerun-if-changed=../scripts/build/preview.mjs");
    // Do not watch the generated bundle — beforeDevCommand writes it on every
    // `tauri dev` start and that would restart the native app in a loop.
    // Official release CI injects this so the binary can attest to Shape Cloud AI.
    // Maintainers also set it at runtime for `tauri:dev` (see docs).
    println!("cargo:rerun-if-env-changed=SHAPE_CLOUD_BUILD_SECRET");
    if let Ok(secret) = env::var("SHAPE_CLOUD_BUILD_SECRET") {
        if !secret.is_empty() {
            println!("cargo:rustc-env=SHAPE_CLOUD_BUILD_SECRET={}", secret);
        }
    }
    // Debug builds can read this. Release binaries use www.useshape.org.
    println!("cargo:rerun-if-env-changed=NEXT_PUBLIC_SHAPE_WEBSITE_URL");
    if let Ok(url) = env::var("NEXT_PUBLIC_SHAPE_WEBSITE_URL") {
        if !url.is_empty() {
            println!("cargo:rustc-env=NEXT_PUBLIC_SHAPE_WEBSITE_URL={}", url);
        }
    }
    if env::var("TARGET").is_ok_and(|t| t.ends_with("windows-msvc")) {
        // Make Tauri's manifest resource available to the lib test binary.
        println!("cargo:rustc-link-search=native={}", env::var("OUT_DIR").unwrap());
    }
    tauri_build::build()
}

/// Debug rebuilds were leaving every previous app_lib object file and
/// incremental session in `target/`. Drop those leftovers at the start of
/// the next build. The compiler writes new ones after this script returns.
fn prune_stale_artifacts() {
    let Ok(out_dir) = env::var("OUT_DIR") else {
        return;
    };
    let Some(profile) = Path::new(&out_dir).ancestors().nth(3) else {
        return;
    };
    let current_build = Path::new(&out_dir).parent().map(|path| path.to_path_buf());
    prune_link_leftovers(&profile.join("deps"));
    prune_old_dirs(&profile.join("incremental"));
    prune_old_dirs_except(&profile.join("build"), current_build.as_deref());
}

fn prune_link_leftovers(deps: &Path) {
    let Ok(entries) = fs::read_dir(deps) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let stale = name.ends_with(".o")
            || name.starts_with(".tmp")
            || name.contains("temp-archive");
        if !stale {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            let _ = fs::remove_dir_all(&path);
        } else {
            let _ = fs::remove_file(&path);
        }
    }
}

fn prune_old_dirs(root: &Path) {
    prune_old_dirs_except(root, None);
}

fn prune_old_dirs_except(root: &Path, keep_path: Option<&Path>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let mut groups: Vec<(String, Vec<(SystemTime, std::path::PathBuf)>)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        if keep_path.is_some_and(|keep| keep == path) {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_string) else {
            continue;
        };
        let Some(key) = crate_key(&name).map(str::to_string) else {
            continue;
        };
        let modified = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        if let Some(group) = groups.iter_mut().find(|(existing, _)| existing == &key) {
            group.1.push((modified, path));
        } else {
            groups.push((key, vec![(modified, path)]));
        }
    }
    for (_, mut dirs) in groups {
        if dirs.len() < 2 {
            continue;
        }
        dirs.sort_by_key(|(modified, _)| *modified);
        dirs.pop();
        for (_, path) in dirs {
            let _ = fs::remove_dir_all(path);
        }
    }
}

fn crate_key(dir_name: &str) -> Option<&str> {
    let (name, hash) = dir_name.rsplit_once('-')?;
    if name.is_empty() || hash.len() < 8 {
        return None;
    }
    if hash.chars().all(|c| c.is_ascii_alphanumeric()) {
        Some(name)
    } else {
        None
    }
}
