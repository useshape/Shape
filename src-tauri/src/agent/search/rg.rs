//! Shared ripgrep search for hybrid retrieval.

use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone)]
pub struct RgHit {
    pub file: String,
    pub line: usize,
    pub excerpt: String,
}

const SKIP_ARGS: &[&str] = &[
    "-g", "!node_modules",
    "-g", "!.git",
    "-g", "!target",
    "-g", "!dist",
    "-g", "!build",
    "-g", "!.next",
];

/// Run ripgrep and return top file:line hits with short excerpts.
pub fn rg_search(project_path: &str, query: &str, top_k: usize) -> Vec<RgHit> {
    if top_k == 0 || query.trim().is_empty() || !Path::new(project_path).exists() {
        return vec![];
    }

    let mut cmd = Command::new("rg");
    cmd.arg("-n")
        .arg("--no-heading")
        .arg("--color=never")
        .arg("-m")
        .arg("3")
        .arg("-F")
        .arg("-e")
        .arg(query)
        .arg(project_path);
    for arg in SKIP_ARGS {
        cmd.arg(arg);
    }

    let output = match cmd.output() {
        Ok(o) => o,
        Err(_) => return git_grep_fallback(project_path, query, top_k),
    };

    if !output.status.success() && output.status.code() != Some(1) {
        return git_grep_fallback(project_path, query, top_k);
    }

    parse_rg_output(project_path, &output.stdout, top_k)
}

fn parse_rg_output(project_root: &str, stdout: &[u8], top_k: usize) -> Vec<RgHit> {
    let root = Path::new(project_root);
    let text = String::from_utf8_lossy(stdout);
    let mut hits = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for line in text.lines() {
        let Some((path_part, line_num, excerpt)) = line.match_indices(':').find_map(|(pos, _)| {
            let (line_str, excerpt) = line[pos + 1..].split_once(':')?;
            Some((&line[..pos], line_str.parse::<usize>().ok()?, excerpt))
        }) else {
            continue;
        };
        let rel = Path::new(path_part)
            .strip_prefix(root)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| path_part.replace('\\', "/"));
        let key = format!("{rel}:{line_num}");
        if !seen.insert(key) {
            continue;
        }
        hits.push(RgHit {
            file: rel,
            line: line_num,
            excerpt: excerpt.trim().to_string(),
        });
        if hits.len() >= top_k {
            break;
        }
    }
    hits
}

fn git_grep_fallback(project_path: &str, query: &str, top_k: usize) -> Vec<RgHit> {
    let output = crate::core::git_bin::git_command()
        .and_then(|mut cmd| Ok(cmd.args(["-C", project_path, "grep", "-n", "-I", "-F", "-e", query]).output()?));
    let Ok(output) = output else {
        return vec![];
    };
    if !output.status.success() {
        return vec![];
    }
    parse_rg_output(project_path, &output.stdout, top_k)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_windows_drive_prefix_and_colons_in_excerpt() {
        let hits = parse_rg_output(r"C:\project", b"C:\\project\\src\\file.rs:42: key: value\n", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].line, 42);
        assert_eq!(hits[0].excerpt, "key: value");
        #[cfg(windows)]
        assert_eq!(hits[0].file, "src/file.rs");
    }
}
