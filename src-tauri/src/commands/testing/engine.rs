//! Fast test selection. Static imports, change impact, a result cache, and
//! batches that can run together. The model is not involved.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Engine {
    E2e,
    Playwright,
    Vitest,
    Jest,
    Cargo,
    Pytest,
    Go,
    Tauri,
    Electron,
}

impl Engine {
    pub fn as_str(&self) -> &'static str {
        match self {
            Engine::E2e => "e2e",
            Engine::Playwright => "playwright",
            Engine::Vitest => "vitest",
            Engine::Jest => "jest",
            Engine::Cargo => "cargo",
            Engine::Pytest => "pytest",
            Engine::Go => "go",
            Engine::Tauri => "tauri",
            Engine::Electron => "electron",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Signals<'a> {
    pub files: &'a [String],
    pub package_json: Option<&'a str>,
}

pub fn detect_engines(signals: &Signals<'_>) -> Vec<Engine> {
    let mut out = Vec::new();
    let has = |suffix: &str| signals.files.iter().any(|f| f.replace('\\', "/").ends_with(suffix));
    let pkg = signals.package_json.unwrap_or("");
    if has("e2e.config.ts") || has("e2e.config.js") || pkg.contains("\"e2e\"") {
        out.push(Engine::E2e);
    }
    if has("playwright.config.ts")
        || has("playwright.config.js")
        || pkg.contains("@playwright/test")
    {
        out.push(Engine::Playwright);
    }
    if has("vitest.config.ts") || has("vitest.config.js") || pkg.contains("\"vitest\"") {
        out.push(Engine::Vitest);
    }
    if has("jest.config.ts") || has("jest.config.js") || pkg.contains("\"jest\"") {
        out.push(Engine::Jest);
    }
    if signals.files.iter().any(|f| f.replace('\\', "/").ends_with("Cargo.toml")) {
        out.push(Engine::Cargo);
    }
    if signals.files.iter().any(|f| f.ends_with("pytest.ini") || f.ends_with("conftest.py") || f.contains("test_"))
        && signals.files.iter().any(|f| f.ends_with(".py"))
    {
        out.push(Engine::Pytest);
    }
    if has("go.mod") {
        out.push(Engine::Go);
    }
    if signals
        .files
        .iter()
        .any(|f| f.replace('\\', "/").contains("src-tauri/"))
    {
        out.push(Engine::Tauri);
    }
    if pkg.contains("\"electron\"") {
        out.push(Engine::Electron);
    }
    out
}

pub fn command_for(engine: &Engine, tests: &[String]) -> String {
    let listed = tests.join(" ");
    match engine {
        Engine::E2e => {
            if listed.is_empty() {
                "npx e2e run".to_string()
            } else {
                format!("npx e2e run {listed}")
            }
        }
        Engine::Playwright => {
            if listed.is_empty() {
                "npx playwright test".to_string()
            } else {
                format!("npx playwright test {listed}")
            }
        }
        Engine::Vitest => {
            if listed.is_empty() {
                "npx vitest run".to_string()
            } else {
                format!("npx vitest run {listed}")
            }
        }
        Engine::Jest => {
            if listed.is_empty() {
                "npx jest".to_string()
            } else {
                format!("npx jest {listed}")
            }
        }
        Engine::Cargo => "cargo test".to_string(),
        Engine::Pytest => {
            if listed.is_empty() {
                "pytest".to_string()
            } else {
                format!("pytest {listed}")
            }
        }
        Engine::Go => "go test ./...".to_string(),
        Engine::Tauri => "cargo test --manifest-path src-tauri/Cargo.toml".to_string(),
        Engine::Electron => "npx playwright test".to_string(),
    }
}

/// Pull relative import specifiers out of a source file. Comments are ignored
/// only when they are full-line; this is a selector, not a parser.
pub fn parse_imports(source: &str) -> Vec<String> {
    let mut out = Vec::new();
    for raw in source.lines() {
        let line = raw.trim();
        if line.starts_with("//") || line.starts_with('#') || line.starts_with('*') {
            continue;
        }
        if let Some(spec) = between(line, "from \"", "\"")
            .or_else(|| between(line, "from '", "'"))
            .or_else(|| between(line, "require(\"", "\")"))
            .or_else(|| between(line, "require('", "')"))
            .or_else(|| between(line, "import(\"", "\")"))
            .or_else(|| between(line, "import('", "')"))
        {
            if !spec.is_empty() {
                out.push(spec.to_string());
            }
        }
    }
    out
}

fn between<'a>(line: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let rest = line.split_once(start)?.1;
    Some(rest.split_once(end)?.0)
}

pub fn is_test_path(path: &str) -> bool {
    let path = path.replace('\\', "/");
    let name = path.rsplit('/').next().unwrap_or(&path);
    name.contains(".test.")
        || name.contains(".spec.")
        || name.starts_with("test_")
        || name.ends_with("_test.go")
        || name.ends_with("_test.rs")
        || path.contains("/__tests__/")
        || path.starts_with("tests/")
}

/// Map a relative import onto a project file when the match is unique enough.
pub fn resolve_import(from: &str, spec: &str, files: &[String]) -> Option<String> {
    if !spec.starts_with('.') {
        return None;
    }
    let from = from.replace('\\', "/");
    let dir = from.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
    let mut combined = String::new();
    if !dir.is_empty() {
        combined.push_str(dir);
        combined.push('/');
    }
    combined.push_str(spec);
    let normalized = normalize_path(&combined);
    let candidates = ["", ".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx"];
    for suffix in candidates {
        let guess = if suffix.is_empty() {
            normalized.clone()
        } else {
            format!("{normalized}{suffix}")
        };
        if files.iter().any(|f| f.replace('\\', "/") == guess) {
            return Some(guess);
        }
    }
    None
}

fn normalize_path(path: &str) -> String {
    let mut stack: Vec<&str> = Vec::new();
    for part in path.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            stack.pop();
        } else {
            stack.push(part);
        }
    }
    stack.join("/")
}

#[derive(Debug, Clone, Default)]
pub struct Impact {
    pub selected: Vec<String>,
    pub uncovered: Vec<String>,
}

/// Tests that import a changed file, plus tests that themselves changed.
/// Source files with no importing test are listed as uncovered.
pub fn affected_tests(files: &[String], sources: &HashMap<String, String>, changed: &[String]) -> Impact {
    let mut importers: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut tests = BTreeSet::new();
    for file in files {
        let rel = file.replace('\\', "/");
        if is_test_path(&rel) {
            tests.insert(rel.clone());
        }
        let Some(text) = sources.get(file).or_else(|| sources.get(&rel)) else {
            continue;
        };
        for spec in parse_imports(text) {
            if let Some(target) = resolve_import(&rel, &spec, files) {
                importers.entry(target).or_default().insert(rel.clone());
            }
        }
    }
    let mut selected = BTreeSet::new();
    let mut uncovered = Vec::new();
    for raw in changed {
        let path = raw.replace('\\', "/").trim_start_matches("./").to_string();
        if is_test_path(&path) {
            selected.insert(path);
            continue;
        }
        let hits = importers.get(&path).cloned().unwrap_or_default();
        if hits.is_empty() {
            if files.iter().any(|f| f.replace('\\', "/") == path) {
                uncovered.push(path);
            }
        } else {
            selected.extend(hits);
        }
    }
    if changed.is_empty() {
        selected = tests;
    }
    Impact {
        selected: selected.into_iter().collect(),
        uncovered,
    }
}

#[cfg(test)]
#[derive(Debug, Default, Clone)]
pub struct ResultCache {
    passed: HashMap<String, String>,
}

#[cfg(test)]
impl ResultCache {
    pub fn new() -> Self {
        Self { passed: HashMap::new() }
    }

    pub fn key(test: &str, source_hash: &str) -> String {
        format!("{test}@{source_hash}")
    }

    pub fn remember(&mut self, test: &str, source_hash: &str, passed: bool) {
        let key = Self::key(test, source_hash);
        if passed {
            self.passed.insert(key, source_hash.to_string());
        } else {
            self.passed.remove(&key);
        }
    }

    pub fn hit(&self, test: &str, source_hash: &str) -> bool {
        self.passed.contains_key(&Self::key(test, source_hash))
    }
}

/// Read the project and say which engine and which tests to run. Bounded walk.
pub fn plan_project(root: &Path, changed: &[String]) -> String {
    let mut files = Vec::new();
    let mut sources = HashMap::new();
    if root.is_dir() {
        for entry in walkdir::WalkDir::new(root)
            .max_depth(6)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_file())
        {
            let rel = entry
                .path()
                .strip_prefix(root)
                .unwrap_or(entry.path())
                .to_string_lossy()
                .replace('\\', "/");
            if rel.contains("node_modules")
                || rel.contains("/target/")
                || rel.contains("/dist/")
                || rel.starts_with("target/")
            {
                continue;
            }
            if files.len() >= 4000 {
                break;
            }
            files.push(rel.clone());
            if sources.len() < 800 && (rel.ends_with(".ts") || rel.ends_with(".tsx") || rel.ends_with(".js") || rel.ends_with(".jsx")) {
                if let Ok(text) = std::fs::read_to_string(entry.path()) {
                    if text.len() <= 200_000 {
                        sources.insert(rel, text);
                    }
                }
            }
        }
    }
    let pkg = std::fs::read_to_string(root.join("package.json")).ok();
    let engines = detect_engines(&Signals {
        files: &files,
        package_json: pkg.as_deref(),
    });
    let impact = affected_tests(&files, &sources, changed);
    let primary = engines.first();
    let command = primary
        .map(|engine| command_for(engine, &impact.selected))
        .unwrap_or_else(|| "No test engine detected.".to_string());
    let names = if engines.is_empty() {
        "none".to_string()
    } else {
        engines.iter().map(|e| e.as_str()).collect::<Vec<_>>().join(", ")
    };
    let selected = if impact.selected.is_empty() {
        "(none)".to_string()
    } else {
        impact.selected.join("\n")
    };
    let uncovered = if impact.uncovered.is_empty() {
        "(none)".to_string()
    } else {
        impact.uncovered.join("\n")
    };
    let batches = parallel_batches(&impact.selected, 4);
    format!(
        "Engines: {names}\nCommand: {command}\nBatches: {}\nSelected tests:\n{selected}\nFiles with no importing test:\n{uncovered}\nRun the command with run_terminal. Playwright and e2e runs can capture screenshots, console, and network. Do not call a model to decide which of these files to run.",
        batches.len()
    )
}

/// Split tests into groups that do not share a directory, so they can run at once.
pub fn parallel_batches(tests: &[String], width: usize) -> Vec<Vec<String>> {
    let width = width.max(1);
    let mut batches: Vec<Vec<String>> = Vec::new();
    let mut current: Vec<String> = Vec::new();
    let mut dirs = BTreeSet::new();
    for test in tests {
        let dir = test.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
        if current.len() >= width || dirs.contains(dir) {
            if !current.is_empty() {
                batches.push(std::mem::take(&mut current));
                dirs.clear();
            }
        }
        dirs.insert(dir.to_string());
        current.push(test.clone());
    }
    if !current.is_empty() {
        batches.push(current);
    }
    batches
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn detects_playwright_vitest_and_tauri() {
        let names = files(&[
            "package.json",
            "vitest.config.ts",
            "playwright.config.ts",
            "e2e.config.ts",
            "src-tauri/Cargo.toml",
            "src/app.tsx",
        ]);
        let pkg = r#"{"devDependencies":{"vitest":"1","@playwright/test":"1","electron":"30"}}"#;
        let engines = detect_engines(&Signals {
            files: &names,
            package_json: Some(pkg),
        });
        let labels: Vec<_> = engines.iter().map(|e| e.as_str()).collect();
        assert!(labels.contains(&"e2e"));
        assert!(labels.contains(&"playwright"));
        assert!(labels.contains(&"vitest"));
        assert!(labels.contains(&"tauri"));
        assert!(labels.contains(&"cargo"));
        assert!(labels.contains(&"electron"));
    }

    #[test]
    fn selects_the_test_that_imports_a_changed_file() {
        let names = files(&[
            "src/button.tsx",
            "src/button.test.tsx",
            "src/other.test.tsx",
        ]);
        let mut sources = HashMap::new();
        sources.insert(
            "src/button.test.tsx".to_string(),
            "import { Button } from \"./button\";\n".to_string(),
        );
        sources.insert(
            "src/other.test.tsx".to_string(),
            "import { x } from \"./missing\";\n".to_string(),
        );
        let impact = affected_tests(&names, &sources, &["src/button.tsx".to_string()]);
        assert_eq!(impact.selected, vec!["src/button.test.tsx".to_string()]);
    }

    #[test]
    fn cache_skips_a_passing_hash_and_forgets_a_failure() {
        let mut cache = ResultCache::new();
        cache.remember("a.test.ts", "h1", true);
        assert!(cache.hit("a.test.ts", "h1"));
        assert!(!cache.hit("a.test.ts", "h2"));
        cache.remember("a.test.ts", "h1", false);
        assert!(!cache.hit("a.test.ts", "h1"));
    }

    #[test]
    fn parallel_batches_keep_one_file_per_directory() {
        let tests = files(&["a/one.test.ts", "a/two.test.ts", "b/three.test.ts"]);
        let batches = parallel_batches(&tests, 4);
        assert_eq!(batches.iter().map(|batch| batch.len()).sum::<usize>(), 3);
        for batch in &batches {
            let mut dirs = BTreeSet::new();
            for test in batch {
                let dir = test.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
                assert!(dirs.insert(dir), "two tests from {dir} landed in one batch");
            }
        }
    }

    #[test]
    fn a_source_file_with_no_test_is_uncovered() {
        let names = files(&["src/lonely.ts", "src/lonely.test.ts"]);
        let impact = affected_tests(&names, &HashMap::new(), &["src/lonely.ts".to_string()]);
        assert!(impact.selected.is_empty());
        assert_eq!(impact.uncovered, vec!["src/lonely.ts".to_string()]);
    }
}
