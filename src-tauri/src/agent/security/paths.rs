use crate::core::error::AppError;
use std::path::{Path, PathBuf};

/// Sensitive file patterns that the AI should never read or write.
/// Matched case-insensitively (CVE-2025-59944 class: Windows/macOS FS).
const SENSITIVE_PATTERNS: &[&str] = &[
    ".env",
    ".env.local",
    ".env.production",
    ".env.development",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "credentials.json",
    "service-account.json",
    "secrets.json",
    "token.json",
    "login.keychain",
    "login.keychain-db",
    ".npmrc",
    ".pypirc",
    "shadow",
    "passwd",
    // Editor / agent config that can lead to RCE if silently rewritten
    // (CVE-2025-61590 / CVE-2025-32018 / CVE-2025-54130 follow-on classes).
    "tasks.json",
    "launch.json",
    "mcp.json",
    "cli.json",
];

/// Filename suffixes matched case-insensitively.
const SENSITIVE_SUFFIXES: &[&str] = &[".code-workspace"];

/// Globs for ripgrep / walkers — keep in sync with `is_sensitive_path`.
pub const SENSITIVE_RG_GLOBS: &[&str] = &[
    "!.env",
    "!.env.*",
    "!*.env",
    "!id_rsa",
    "!id_ed25519",
    "!id_ecdsa",
    "!credentials.json",
    "!service-account.json",
    "!secrets.json",
    "!token.json",
    "!.npmrc",
    "!.pypirc",
    "!.git",
    "!.ssh",
    "!.gnupg",
    "!.aws",
];

/// Editor config dirs — `settings.json` only sensitive inside these.
const EDITOR_CONFIG_DIRS: &[&str] = &[".vscode", ".cursor", ".shape"];

/// Directories that should never be written to by the AI.
const PROTECTED_DIRS: &[&str] = &[
    ".git",
    ".ssh",
    ".gnupg",
    ".aws",
    ".azure",
    ".kube",
    ".docker",
    "Keychains",
];

fn ascii_eq_ignore_case(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

fn ascii_ends_with_ignore_case(value: &str, suffix: &str) -> bool {
    let v = value.as_bytes();
    let s = suffix.as_bytes();
    if s.len() > v.len() {
        return false;
    }
    v[v.len() - s.len()..].eq_ignore_ascii_case(s)
}

fn under_editor_config_dir(path: &Path) -> bool {
    for component in path.components() {
        if let std::path::Component::Normal(c) = component {
            let c_str = c.to_string_lossy();
            for dir in EDITOR_CONFIG_DIRS {
                if ascii_eq_ignore_case(&c_str, dir) {
                    return true;
                }
            }
        }
    }
    false
}

/// Map a model path onto the open project.
/// `/app/regex.txt` and `/workspace/foo` become project-relative `regex.txt` / `foo`.
/// A relative `app/page.tsx` stays `app/page.tsx`.
fn is_host_absolute(user_path: &str) -> bool {
    if !Path::new(user_path).is_absolute() {
        return false;
    }
    let lower = user_path.to_ascii_lowercase();
    !(lower == "/app"
        || lower.starts_with("/app/")
        || lower == "/workspace"
        || lower.starts_with("/workspace/"))
}

fn project_relative_from_unix_root(user_path: &str) -> String {
    let unix_rooted = user_path.starts_with('/') && !user_path.starts_with("//");
    let cleaned = user_path
        .trim_start_matches('/')
        .trim_start_matches('\\');
    if !unix_rooted {
        return cleaned.to_string();
    }
    let lower = cleaned.to_ascii_lowercase();
    for prefix in ["app/", "app\\", "workspace/", "workspace\\"] {
        if lower.starts_with(prefix) {
            return cleaned[prefix.len()..].to_string();
        }
    }
    if lower == "app" || lower == "workspace" {
        return String::new();
    }
    cleaned.to_string()
}

fn without_extended_prefix(path: PathBuf) -> PathBuf {
    PathBuf::from(crate::core::paths::strip_extended_path_prefix(
        &path.to_string_lossy(),
    ))
}

/// Resolve a user-provided path to an absolute path within the project root.
/// Returns an error if the path escapes the project boundary.
pub fn resolve_safe_path(user_path: &str, project_root: &str) -> Result<PathBuf, AppError> {
    if project_root.is_empty() {
        return Err(AppError::Message(
            "No project is open. Cannot resolve path.".to_string(),
        ));
    }

    let root = PathBuf::from(project_root);
    let canonical_root = root.canonicalize().map_err(|e| {
        AppError::Message(format!("Cannot resolve project root: {}", e))
    })?;

    // Strip leading separators to prevent absolute path injection.
    // Harbor/Terminal-Bench cwd is `/app` (sometimes `/workspace`). On Windows
    // `/app/foo` is not an absolute path, so joining it as-is created
    // `{project}/app/foo` and the official verifier never saw the file.
    let cleaned = project_relative_from_unix_root(user_path);

    // Block explicit traversal patterns before resolution
    if cleaned.contains("..") {
        return Err(AppError::Message(
            "Path traversal (..) is not allowed.".to_string(),
        ));
    }

    let target = if is_host_absolute(user_path) {
        PathBuf::from(user_path)
    } else if cleaned.is_empty() {
        root.clone()
    } else {
        root.join(&cleaned)
    };

    // Resolve the nearest existing ancestor, including symlinks, before appending
    // the missing components. Checking only the immediate parent misses a link
    // further up the path when multiple directories have yet to be created.
    let mut ancestor = target.as_path();
    loop {
        match std::fs::symlink_metadata(ancestor) {
            Ok(_) => break,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                ancestor = ancestor.parent().ok_or_else(|| {
                    AppError::Message("Cannot resolve path ancestor.".to_string())
                })?;
            }
            Err(e) => return Err(AppError::Message(format!("Cannot resolve path: {}", e))),
        }
    }
    let canonical_ancestor = ancestor.canonicalize().map_err(|e| {
        AppError::Message(format!("Cannot resolve path: {}", e))
    })?;
    let remainder = target.strip_prefix(ancestor).map_err(|e| {
        AppError::Message(format!("Cannot resolve path: {}", e))
    })?;
    let resolved = if remainder.as_os_str().is_empty() {
        canonical_ancestor
    } else {
        canonical_ancestor.join(remainder)
    };

    // Path::starts_with matches whole components (not string prefixes), so
    // C:\proj does not authorize C:\proj-evil (CVE-2025-54794 class).
    if resolved.starts_with(&canonical_root) || crate::agent::scratch::is_under_scratch(&resolved)
    {
        return Ok(without_extended_prefix(resolved));
    }
    Err(AppError::Message(format!(
        "Access denied: path '{}' is outside the project directory.",
        user_path
    )))
}

/// Template env files are safe to read (no secrets); real `.env*` stay blocked.
pub fn is_env_template_name(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        ".env.example" | ".env.sample" | ".env.template"
    )
}

/// `.env`, `.env.local`, `local.env`, and the same names in any case.
/// `.env.example`, `.env.sample`, and `.env.template` are not environment files.
pub fn is_env_file_name(name: &str) -> bool {
    if is_env_template_name(name) {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    lower == ".env" || lower.starts_with(".env.") || lower.ends_with(".env")
}

pub fn is_env_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(is_env_file_name)
}

/// An environment file inside the project. Other secret files stay closed.
pub fn validate_env_read_path(user_path: &str, project_root: &str) -> Result<PathBuf, AppError> {
    let resolved = resolve_safe_path(user_path, project_root)?;
    if !is_env_file(&resolved) {
        return Err(AppError::Message(
            "This path is not an environment file.".to_string(),
        ));
    }
    Ok(resolved)
}

/// Keep the name, drop the value. `OPENROUTER_API="secret"` becomes `OPENROUTER_API=`.
pub fn redact_env_values(content: &str) -> String {
    let mut out = String::with_capacity(content.len());
    for line in content.split_inclusive('\n') {
        let raw = line.trim_end_matches(['\n', '\r']);
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            out.push_str(line);
            continue;
        }
        let exported = trimmed.get(..7).is_some_and(|prefix| prefix.eq_ignore_ascii_case("export "));
        let body = if exported { &trimmed[7..] } else { trimmed };
        if let Some((key, _)) = body.split_once('=') {
            let key = key.trim();
            if env_key_ok(key) {
                let lead = raw.len() - raw.trim_start().len();
                out.push_str(&raw[..lead]);
                if exported {
                    out.push_str("export ");
                }
                out.push_str(key);
                out.push('=');
                if line.ends_with('\n') {
                    out.push('\n');
                }
                continue;
            }
        }
        out.push_str(line);
    }
    out
}

fn env_key_ok(key: &str) -> bool {
    !key.is_empty()
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Check if a file path targets a sensitive file that should not be accessible.
pub fn is_sensitive_path(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");

    if is_env_file_name(name) {
        return true;
    }

    for pattern in SENSITIVE_PATTERNS {
        if ascii_eq_ignore_case(name, pattern) {
            return true;
        }
    }
    for suffix in SENSITIVE_SUFFIXES {
        if ascii_ends_with_ignore_case(name, suffix) {
            return true;
        }
    }

    // settings.json under editor config dirs only (CVE-2025-54130 class).
    if ascii_eq_ignore_case(name, "settings.json") && under_editor_config_dir(path) {
        return true;
    }

    under_protected_dir(path)
}

/// Block UI/IPC access to home credential directories.
/// Project secret files stay readable in the IDE. The agent uses validate_read_path.
/// Does not require a project root — used for desktop FS commands the IDE invokes.
pub fn assert_ipc_path_allowed(path: &str) -> Result<(), AppError> {
    let normalized = path.replace('\\', "/").to_ascii_lowercase();
    // Shape's own MCP config lives in the app data dir and is edited from Settings.
    if normalized.ends_with("/shape/mcp.json") {
        return Ok(());
    }
    // The file view is the user. Secret files open and save there.
    // The agent still goes through validate_read_path, which keeps them closed.
    // Soft block for home SSH / AWS even when the leaf name alone is not listed.
    let lower = path.replace('\\', "/").to_ascii_lowercase();
    for marker in [
        "/.ssh/",
        "/.aws/",
        "/.gnupg/",
        "/.kube/",
        "/library/keychains/",
        "/.ssh",
    ] {
        if lower.contains(marker) {
            return Err(AppError::Message(format!(
                "Access denied: '{}' is under a protected credentials directory.",
                path
            )));
        }
    }
    Ok(())
}

/// Canonicalize `path` and reject credential targets.
pub fn canonicalize_ipc_path(path: &str) -> Result<PathBuf, AppError> {
    let resolved = PathBuf::from(path).canonicalize().map_err(AppError::Io)?;
    assert_ipc_path_allowed(&resolved.to_string_lossy())?;
    Ok(resolved)
}

/// `path` must already be canonical. Rejects siblings that only share a prefix
/// (`…/skills-extra` is not inside `…/skills`).
pub fn assert_resolved_within(path: &Path, root: &Path) -> Result<(), AppError> {
    if path.starts_with(root) {
        return Ok(());
    }
    Err(AppError::Message(format!(
        "Access denied: '{}' is outside '{}'.",
        path.display(),
        root.display()
    )))
}

fn expand_user_path(user_path: &str) -> PathBuf {
    let trimmed = user_path.trim();
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    if trimmed == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    }
    PathBuf::from(trimmed)
}

/// Absolute local reads (Chat / Cowork @ mentions) — still block secrets.
pub fn validate_user_read_path(user_path: &str) -> Result<PathBuf, AppError> {
    let expanded = expand_user_path(user_path);
    if !expanded.is_absolute() {
        if let Some(home) = dirs::home_dir() {
            let joined = home.join(expanded);
            return canonicalize_ipc_path(&joined.to_string_lossy());
        }
        return Err(AppError::Message(
            "No project is open. Use an absolute path or a home-relative path.".to_string(),
        ));
    }
    canonicalize_ipc_path(&expanded.to_string_lossy())
}

/// Validate a path for read operations. Project-relative when a folder is open;
/// otherwise an absolute or home-relative path the user referenced.
pub fn validate_read_path(user_path: &str, project_root: &str) -> Result<PathBuf, AppError> {
    let project_ok = if !project_root.is_empty() {
        resolve_safe_path(user_path, project_root)
    } else {
        Err(AppError::Message("No project is open.".to_string()))
    };

    let resolved = match project_ok {
        Ok(path) => path,
        Err(err) => {
            let looks_external = Path::new(user_path).is_absolute()
                || user_path.starts_with('~')
                || project_root.is_empty();
            if looks_external {
                validate_user_read_path(user_path)?
            } else {
                return Err(err);
            }
        }
    };

    if is_sensitive_path(&resolved) {
        return Err(AppError::Message(format!(
            "Access denied: '{}' is a sensitive file and cannot be read by the AI.",
            user_path
        )));
    }

    Ok(resolved)
}

fn under_protected_dir(path: &Path) -> bool {
    for component in path.components() {
        if let std::path::Component::Normal(c) = component {
            let c_str = c.to_string_lossy();
            for dir in PROTECTED_DIRS {
                if ascii_eq_ignore_case(&c_str, dir) {
                    return true;
                }
            }
        }
    }
    false
}

/// Environment files stay closed unless this task granted `env_write`.
/// Other secret files stay closed either way.
pub fn write_blocked_as_sensitive(path: &Path, allow_env: bool) -> bool {
    if !is_sensitive_path(path) {
        return false;
    }
    if allow_env && is_env_file(path) && !under_protected_dir(path) {
        return false;
    }
    true
}

pub fn env_write_required_message() -> &'static str {
    "Creating or changing an environment file needs an explicit grant. Call request_access with scope env_write and wait for it to return. That grant lasts for the rest of this task. No setting opens this."
}

/// Validate a path for write operations. More restrictive than read.
pub fn validate_write_path(user_path: &str, project_root: &str) -> Result<PathBuf, AppError> {
    validate_write_path_for(user_path, project_root, false)
}

pub fn validate_write_path_for(
    user_path: &str,
    project_root: &str,
    allow_env: bool,
) -> Result<PathBuf, AppError> {
    let resolved = resolve_safe_path(user_path, project_root)?;

    if write_blocked_as_sensitive(&resolved, allow_env) {
        return Err(AppError::Message(format!(
            "Access denied: '{}' is a sensitive/protected file and cannot be modified by the AI.",
            user_path
        )));
    }

    Ok(resolved)
}

/// Validate a path for delete operations. Most restrictive — no directory deletion.
pub fn validate_delete_path(user_path: &str, project_root: &str) -> Result<PathBuf, AppError> {
    validate_delete_path_for(user_path, project_root, false)
}

pub fn validate_delete_path_for(
    user_path: &str,
    project_root: &str,
    allow_env: bool,
) -> Result<PathBuf, AppError> {
    let resolved = resolve_safe_path(user_path, project_root)?;

    if write_blocked_as_sensitive(&resolved, allow_env) {
        return Err(AppError::Message(format!(
            "Access denied: '{}' is a protected path and cannot be deleted.",
            user_path
        )));
    }

    // Prevent bulk-deletion of directories by the AI
    if resolved.is_dir() {
        return Err(AppError::Message(
            "The AI cannot delete directories. Only individual files can be deleted. \
             If you need to remove a directory, please do it manually."
                .to_string(),
        ));
    }

    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unix_app_root_maps_into_the_project_not_a_nested_app_folder() {
        let root = std::env::temp_dir().join(format!(
            "shape-app-root-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let root_s = root.to_string_lossy().into_owned();
        let resolved = resolve_safe_path("/app/regex.txt", &root_s).unwrap();
        assert_eq!(resolved.file_name().unwrap(), "regex.txt");
        assert_eq!(
            resolved.parent().unwrap().canonicalize().unwrap(),
            root.canonicalize().unwrap()
        );
        let nested = resolve_safe_path("app/page.tsx", &root_s).unwrap();
        assert_eq!(nested.file_name().unwrap(), "page.tsx");
        assert_eq!(nested.parent().unwrap().file_name().unwrap(), "app");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_traversal_blocked() {
        let result = resolve_safe_path("../../etc/passwd", "C:\\test\\project");
        assert!(result.is_err());
    }

    #[test]
    fn test_sensitive_detection() {
        assert!(is_sensitive_path(Path::new("/project/.env")));
        assert!(is_sensitive_path(Path::new("/project/.env.local")));
        assert!(is_sensitive_path(Path::new("/project/.git/config")));
        assert!(is_sensitive_path(Path::new("/project/id_rsa")));
        assert!(!is_sensitive_path(Path::new("/project/src/main.rs")));
        assert!(!is_sensitive_path(Path::new("/project/.env.example")));
        assert!(!is_sensitive_path(Path::new("/project/.env.sample")));
        assert!(!is_sensitive_path(Path::new("/project/.env.template")));
        // Workspace TLS material is a normal coding artifact (certs, jwt keys).
        assert!(!is_sensitive_path(Path::new("/project/ssl/cert.pem")));
        assert!(!is_sensitive_path(Path::new("/project/ssl/key.key")));
    }

    #[test]
    fn env_values_are_stripped_to_the_name() {
        let raw = "OPENROUTER_API=\"sk-test\"\n# keep\nexport FOO=bar\nnot a pair\nOPENROUTER-API=secret\n";
        let redacted = redact_env_values(raw);
        assert_eq!(
            redacted,
            "OPENROUTER_API=\n# keep\nexport FOO=\nnot a pair\nOPENROUTER-API=\n"
        );
        assert!(!redacted.contains("sk-test"));
        assert!(!redacted.contains("secret"));
        assert!(!is_env_file_name(".env.example"));
        assert!(is_env_file_name(".env.local"));
        assert!(is_env_file_name("local.env"));
        assert!(write_blocked_as_sensitive(Path::new("/project/.env"), false));
        assert!(!write_blocked_as_sensitive(Path::new("/project/.env"), true));
        assert!(write_blocked_as_sensitive(Path::new("/project/.git/.env"), true));
        assert!(write_blocked_as_sensitive(Path::new("/project/id_rsa"), true));
    }

    #[test]
    fn env_redaction_accepts_non_ascii_lines() {
        let raw = "éééé=value\nexport KEY=secret\n";
        assert_eq!(redact_env_values(raw), "éééé=value\nexport KEY=\n");
    }

    #[test]
    fn missing_descendants_of_symlink_cannot_escape_project() {
        let temp = std::env::temp_dir().join(format!("shape-path-link-{}", uuid::Uuid::new_v4()));
        let root = temp.join("project");
        let outside = temp.join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let link = root.join("link");
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_dir(&outside, &link);
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&outside, &link);
        if linked.is_ok() {
            assert!(resolve_safe_path("link/new/file.txt", &root.to_string_lossy()).is_err());
        }
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn existing_file_resolves_without_a_trailing_separator() {
        let root = std::env::temp_dir().join(format!("shape-path-file-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("file.txt"), "content").unwrap();
        let resolved = resolve_safe_path("file.txt", &root.to_string_lossy()).unwrap();
        assert_eq!(std::fs::read_to_string(resolved).unwrap(), "content");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_sensitive_case_insensitive() {
        assert!(is_sensitive_path(Path::new("/project/.ENV")));
        assert!(is_sensitive_path(Path::new("/project/.Git/config")));
        assert!(is_sensitive_path(Path::new("/project/Id_Rsa")));
        assert!(is_sensitive_path(Path::new("/project/.vscode/Tasks.json")));
        assert!(is_sensitive_path(Path::new("/project/Foo.CODE-WORKSPACE")));
        assert!(is_sensitive_path(Path::new("/project/.cursor/MCP.json")));
        assert!(is_sensitive_path(Path::new("/project/.vscode/settings.json")));
        assert!(is_sensitive_path(Path::new("/project/.VsCode/Settings.JSON")));
        assert!(!is_sensitive_path(Path::new("/project/app/settings.json")));
        assert!(is_sensitive_path(Path::new("/project/.git/hooks/pre-commit")));
        assert!(is_sensitive_path(Path::new(
            "/Users/ada/.ssh/id_ed25519"
        )));
        assert!(is_sensitive_path(Path::new(
            "/Users/ada/Library/Keychains/login.keychain-db"
        )));
        assert!(assert_ipc_path_allowed("/Users/ada/.ssh/config").is_err());
        assert!(assert_ipc_path_allowed("/Users/ada/src/main.rs").is_ok());
        assert!(assert_ipc_path_allowed("/project/.env").is_ok());
        assert!(assert_ipc_path_allowed("/project/.env.local").is_ok());
        assert!(assert_ipc_path_allowed("/project/local.env").is_ok());
        assert!(assert_ipc_path_allowed("/project/id_rsa").is_ok());
        assert!(assert_ipc_path_allowed("/project/.npmrc").is_ok());
        assert!(is_sensitive_path(Path::new("/project/.env")));
        assert!(is_sensitive_path(Path::new("/project/id_rsa")));
    }

    #[test]
    fn resolved_file_must_stay_inside_its_root() {
        let temp = std::env::temp_dir().join(format!(
            "shape-skill-root-{}",
            std::process::id()
        ));
        let root = temp.join("skills");
        let sibling = temp.join("skills-extra");
        let _ = std::fs::remove_dir_all(&temp);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&sibling).unwrap();
        let inside = root.join("notes.md");
        let outside = sibling.join("notes.md");
        std::fs::write(&inside, "skill").unwrap();
        std::fs::write(&outside, "other").unwrap();

        let root_real = root.canonicalize().unwrap();
        assert!(assert_resolved_within(&inside.canonicalize().unwrap(), &root_real).is_ok());
        assert!(assert_resolved_within(&outside.canonicalize().unwrap(), &root_real).is_err());

        let link = root.join("linked.md");
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&outside, &link);
        #[cfg(not(windows))]
        let linked = std::os::unix::fs::symlink(&outside, &link);
        if linked.is_ok() {
            let resolved = link.canonicalize().unwrap();
            assert!(
                assert_resolved_within(&resolved, &root_real).is_err(),
                "a symlink inside the skill root must not resolve outside it"
            );
        }

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn test_allows_project_relative_paths() {
        let temp = std::env::temp_dir().join("shape-path-security-test");
        let _ = std::fs::create_dir_all(&temp);
        let root = temp.to_string_lossy();
        let result = resolve_safe_path("src/main.ts", root.as_ref());
        assert!(result.is_ok());
        let shown = result.unwrap().to_string_lossy().into_owned();
        assert!(
            !shown.contains(r"\\?\"),
            "tool paths must not use the Windows extended prefix: {shown}"
        );
        let _ = std::fs::remove_dir_all(&temp);
    }
}
