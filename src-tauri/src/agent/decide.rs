//! Tool packs for one chat turn. Security checks do not read this.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Capability {
    Ask,
    Plan,
    Code,
}

impl Capability {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "Ask",
            Self::Plan => "Plan",
            Self::Code => "Code",
        }
    }

    pub fn is_read_only(self) -> bool {
        matches!(self, Self::Ask | Self::Plan)
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "ask" => Some(Self::Ask),
            "plan" => Some(Self::Plan),
            "code" | "review" | "agent" => Some(Self::Code),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Packs {
    pub workspace: bool,
    pub plugins: bool,
    pub browse: bool,
    pub web: bool,
    pub git: bool,
    pub terminal: bool,
    pub media: bool,
    pub reverse: bool,
    pub mods: bool,
    /// Codebase map, adversarial review, and scheduled follow-ups.
    pub explore: bool,
    /// git commit, branch, and sync. Status, diff, and log stay on `git`.
    pub git_write: bool,
}

impl Packs {
    pub fn union(self, other: Self) -> Self {
        Self {
            workspace: self.workspace || other.workspace,
            plugins: self.plugins || other.plugins,
            browse: self.browse || other.browse,
            web: self.web || other.web,
            git: self.git || other.git,
            terminal: self.terminal || other.terminal,
            media: self.media || other.media,
            reverse: self.reverse || other.reverse,
            mods: self.mods || other.mods,
            explore: self.explore || other.explore,
            git_write: self.git_write || other.git_write,
        }
    }

    /// Settings can only remove packs. They cannot grant a pack the kernel withheld.
    pub fn clamp(self, browse_enabled: bool, shell_enabled: bool, reverse_enabled: bool) -> Self {
        Self {
            browse: self.browse && browse_enabled,
            terminal: self.terminal && shell_enabled,
            reverse: self.reverse && reverse_enabled,
            ..self
        }
    }

    pub fn signature(self) -> String {
        format!(
            "{}{}{}{}{}{}{}{}{}{}{}",
            self.workspace as u8,
            self.plugins as u8,
            self.browse as u8,
            self.web as u8,
            self.git as u8,
            self.terminal as u8,
            self.media as u8,
            self.reverse as u8,
            self.mods as u8,
            self.explore as u8,
            self.git_write as u8,
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContextNeed {
    pub repo_map: bool,
    pub diagnostics: bool,
    pub git_status: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Locks {
    pub browse_enabled: bool,
    pub shell_enabled: bool,
    pub allow_upgrade: bool,
    pub reverse_enabled: bool,
}

impl Default for Locks {
    fn default() -> Self {
        Self {
            browse_enabled: true,
            shell_enabled: true,
            allow_upgrade: true,
            reverse_enabled: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnDecision {
    pub capability: Capability,
    pub packs: Packs,
    pub skills: Vec<&'static str>,
    pub context: ContextNeed,
    pub confident: bool,
}

/// A typed message starts from the working set. A hidden thread or follow-up
/// resume keeps packs already loaded, so that result can still use them.
pub fn packs_for_user_turn(stored: Packs, decision: Packs, resume: bool) -> Packs {
    if resume {
        stored.union(decision)
    } else {
        decision
    }
}

pub fn decide(
    _message: &str,
    _sticky: Option<Capability>,
    locks: Locks,
    _hint: Option<Capability>,
) -> TurnDecision {
    let recover_git = wants_git_recovery(_message);
    let packs = Packs {
        workspace: true,
        plugins: false,
        browse: false,
        web: true,
        git: true,
        terminal: true,
        media: false,
        reverse: false,
        mods: false,
        explore: false,
        git_write: recover_git,
    }
    .clamp(locks.browse_enabled, locks.shell_enabled, locks.reverse_enabled);

    TurnDecision {
        capability: Capability::Code,
        packs,
        skills: if recover_git { vec!["git"] } else { Vec::new() },
        context: ContextNeed {
            repo_map: true,
            diagnostics: true,
            git_status: true,
        },
        confident: true,
    }
}

/// Lost-checkout / merge-recovery tasks need git write tools and the git skill.
/// Everyday edits should not pay that schema cost.
pub fn wants_git_recovery(message: &str) -> bool {
    let t = message.trim().to_ascii_lowercase();
    let lost = t.contains("can't find")
        || t.contains("cannot find")
        || t.contains("can't find those changes")
        || t.contains("lost")
        || t.contains("checked out")
        || t.contains("checkout")
        || t.contains("reflog")
        || t.contains("dangling");
    let restore = t.contains("merge")
        || t.contains("recover")
        || t.contains("restore")
        || t.contains("find them")
        || t.contains("find those");
    lost && restore
}

/// True only when they asked for a plan instead of the implementation.
pub fn wants_plan_document(message: &str) -> bool {
    let t = message.trim().to_ascii_lowercase();
    let no_code = t.contains("don't implement")
        || t.contains("do not implement")
        || t.contains("dont implement")
        || t.contains("without implementing")
        || t.contains("don't write code")
        || t.contains("do not write code")
        || t.contains("just a plan")
        || t.contains("plan only")
        || t.contains("only a plan");
    if no_code {
        return true;
    }
    let plan_ask = t.contains("write a plan")
        || t.contains("make a plan")
        || t.contains("save a plan")
        || t.contains("draft a plan");
    if !plan_ask {
        return false;
    }
    let also_build = t.contains("then implement")
        || t.contains("then build")
        || t.contains("then write")
        || t.contains("and implement")
        || t.contains("and build")
        || t.contains("then code");
    plan_ask && !also_build
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_ignore_the_wording() {
        let locks = Locks::default();
        let question = decide("Why is the button disabled?", None, locks, Some(Capability::Ask));
        let edit = decide("Fix the parser and run the tests", None, locks, None);
        assert_eq!(question.packs, edit.packs);
        assert!(question.packs.workspace);
        assert!(question.packs.terminal);
        assert!(question.packs.git);
        assert!(!question.packs.git_write);
        assert!(question.skills.is_empty());
        assert!(question.packs.web);
        assert!(!question.packs.browse);
        assert!(!question.packs.media);
        assert!(!question.packs.plugins);
        assert!(!question.packs.reverse);
        assert!(!question.packs.mods);
        assert!(question.confident);
        assert_eq!(question.capability, Capability::Code);
    }

    #[test]
    fn a_lost_checkout_loads_git_write_and_the_git_skill() {
        let decision = decide(
            "I just made some changes to my personal site and checked out master, but now I can't find those changes. Please help me find them and merge them into master.",
            None,
            Locks::default(),
            None,
        );
        assert!(decision.packs.git_write);
        assert_eq!(decision.skills, vec!["git"]);
        assert!(!wants_git_recovery("Fix the parser and run the tests"));
    }

    #[test]
    fn shell_lock_removes_the_terminal() {
        let locks = Locks {
            shell_enabled: false,
            ..Locks::default()
        };
        let d = decide("run the tests", None, locks, None);
        assert!(!d.packs.terminal);
        assert!(d.packs.workspace);
    }

    #[test]
    fn a_new_message_drops_packs_loaded_on_an_earlier_turn() {
        let stored = Packs {
            workspace: true,
            browse: true,
            web: true,
            git: true,
            terminal: true,
            media: true,
            plugins: true,
            reverse: true,
            mods: true,
            explore: true,
            git_write: true,
        };
        let decision = decide("say hello", None, Locks::default(), None).packs;
        let fresh = packs_for_user_turn(stored, decision, false);
        assert!(!fresh.browse);
        assert!(!fresh.media);
        assert!(!fresh.plugins);
        assert!(!fresh.reverse);
        assert!(fresh.workspace);
        assert!(fresh.terminal);
        let resumed = packs_for_user_turn(stored, decision, true);
        assert!(resumed.browse);
        assert!(resumed.media);
    }

    #[test]
    fn plan_document_is_a_phrase_not_a_tool_set() {
        assert!(!wants_plan_document(
            "Build a marketplace. Before coding, research itch.io."
        ));
        assert!(wants_plan_document(
            "Write a plan for auth. Don't implement yet."
        ));
        assert!(!wants_plan_document(
            "Write a plan then implement the marketplace"
        ));
    }
}
