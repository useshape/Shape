//! Install a skill with the Vercel skills CLI, then read it back from the project.

use serde_json::Value;
use std::path::{Path, PathBuf};

use super::common::{error_outcome, get_str};
use super::terminal::run_with_approval;
use super::{ToolCtx, ToolOutcome};
use crate::agent::security::commands::SKILL_INSTALL_REASON;

pub(super) async fn tool_install_skill(args: &Value, ctx: &ToolCtx<'_>) -> ToolOutcome {
    if ctx.project_path.is_empty() {
        return error_outcome("install_skill", "No project open.");
    }
    let source = match get_str(args, "source") {
        Ok(s) => s,
        Err(e) => return error_outcome("install_skill", &e),
    };
    let skill = match get_str(args, "skill") {
        Ok(s) => s,
        Err(e) => return error_outcome("install_skill", &e),
    };
    let command = match install_command(&source, &skill) {
        Ok(cmd) => cmd,
        Err(e) => return error_outcome("install_skill", &e),
    };
    run_with_approval(&command, SKILL_INSTALL_REASON, ctx).await
}

pub(super) fn tool_load_installed(project: &str, name: &str) -> Option<String> {
    if name == "catalog" {
        return Some(list_installed(project));
    }
    read_installed(project, name)
}

fn install_command(source: &str, skill: &str) -> Result<String, String> {
    if !valid_source(source) {
        return Err(
            "source must be owner/repo, owner/repo@ref, or an https URL on github.com, gitlab.com, or skills.sh."
                .to_string(),
        );
    }
    if !valid_skill_name(skill) {
        return Err("skill must be a skill name, or * for every skill in that source.".to_string());
    }
    Ok(format!(
        "npx --yes skills add {source} --skill {skill} -a universal -y"
    ))
}

fn valid_source(source: &str) -> bool {
    if source.is_empty() || source.len() > 200 {
        return false;
    }
    if source.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    if let Some(rest) = source
        .strip_prefix("https://github.com/")
        .or_else(|| source.strip_prefix("https://gitlab.com/"))
        .or_else(|| source.strip_prefix("https://skills.sh/"))
    {
        return !rest.is_empty()
            && rest
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.' | '@'));
    }
    let mut parts = source.split('/');
    let (Some(owner), Some(repo)) = (parts.next(), parts.next()) else {
        return false;
    };
    if parts.next().is_some() {
        return false;
    }
    let (repo, rev) = match repo.split_once('@') {
        Some((repo, rev)) => (repo, Some(rev)),
        None => (repo, None),
    };
    slug(owner) && slug(repo) && rev.map(slug).unwrap_or(true)
}

fn valid_skill_name(skill: &str) -> bool {
    skill == "*" || slug(skill)
}

fn slug(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn skills_root(project: &str) -> PathBuf {
    Path::new(project).join(".agents").join("skills")
}

fn list_installed(project: &str) -> String {
    let root = skills_root(project);
    let Ok(entries) = std::fs::read_dir(&root) else {
        return "No skills are installed in .agents/skills. Use install_skill to add one.".to_string();
    };
    let mut names = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.join("SKILL.md").is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if slug(name) {
                    names.push(name.to_string());
                }
            }
        }
    }
    names.sort();
    if names.is_empty() {
        "No skills are installed in .agents/skills. Use install_skill to add one.".to_string()
    } else {
        format!(
            "Installed skills: {}.\nCall load_skill with one of these names. A rule inside a skill is skill-name/rule-id.",
            names.join(", ")
        )
    }
}

fn read_installed(project: &str, name: &str) -> Option<String> {
    let name = name.trim();
    if name.is_empty() || name.contains("..") || name.contains('\\') {
        return None;
    }
    let (skill, rule) = match name.split_once('/') {
        Some((skill, rule)) => {
            if rule.contains('/') || !slug(skill) || !slug(rule) {
                return None;
            }
            (skill, Some(rule))
        }
        None => {
            if !slug(name) {
                return None;
            }
            (name, None)
        }
    };
    let root = skills_root(project).join(skill);
    let file = match rule {
        Some(rule) => root.join("rules").join(format!("{rule}.md")),
        None => root.join("SKILL.md"),
    };
    let root = root.canonicalize().ok()?;
    let file = file.canonicalize().ok()?;
    if !file.starts_with(&root) {
        return None;
    }
    let text = std::fs::read_to_string(&file).ok()?;
    const MAX: usize = 24_000;
    if text.len() > MAX {
        Some(format!("{}\n\n[truncated]", &text[..MAX]))
    } else {
        Some(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_command_is_the_vercel_cli() {
        let cmd = install_command("vercel-labs/agent-skills", "vercel-react-best-practices").unwrap();
        assert_eq!(
            cmd,
            "npx --yes skills add vercel-labs/agent-skills --skill vercel-react-best-practices -a universal -y"
        );
    }

    #[test]
    fn install_command_rejects_shell_syntax() {
        assert!(install_command("vercel-labs/agent-skills && calc", "x").is_err());
        assert!(install_command("vercel-labs/agent-skills", "skill;rm").is_err());
        assert!(install_command("https://github.com/vercel-labs/agent-skills", "*").is_ok());
    }

    #[test]
    fn installed_skill_reads_skill_md_only_inside_the_folder() {
        let dir = std::env::temp_dir().join(format!("shape-installed-skill-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let skill = dir.join(".agents").join("skills").join("demo");
        std::fs::create_dir_all(skill.join("rules")).unwrap();
        std::fs::write(skill.join("SKILL.md"), "demo index").unwrap();
        std::fs::write(skill.join("rules").join("one.md"), "rule one").unwrap();
        let project = dir.to_str().unwrap();
        assert_eq!(read_installed(project, "demo").as_deref(), Some("demo index"));
        assert_eq!(read_installed(project, "demo/one").as_deref(), Some("rule one"));
        assert!(read_installed(project, "../secret").is_none());
        assert!(read_installed(project, "demo/../../secret").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
