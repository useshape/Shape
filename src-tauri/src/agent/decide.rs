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
    pub fn talk() -> Self {
        Self {
            workspace: true,
            plugins: true,
            web: true,
            terminal: true,
            ..Self::default()
        }
    }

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
    pub fn clamp(
        self,
        browse_enabled: bool,
        shell_enabled: bool,
        reverse_enabled: bool,
        web_enabled: bool,
    ) -> Self {
        Self {
            browse: self.browse && browse_enabled,
            terminal: self.terminal && shell_enabled,
            reverse: self.reverse && reverse_enabled,
            web: self.web && web_enabled,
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
    pub web_enabled: bool,
}

impl Default for Locks {
    fn default() -> Self {
        Self {
            browse_enabled: true,
            shell_enabled: true,
            allow_upgrade: true,
            reverse_enabled: false,
            web_enabled: true,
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
    message: &str,
    _sticky: Option<Capability>,
    locks: Locks,
    _hint: Option<Capability>,
) -> TurnDecision {
    // Everyday tools stay listed. Extra packs, including git write, come from
    // Classify-1 in the steer call, not from words in the message.
    // `load_tools` is the mid-turn fallback.
    let _ = message;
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
        git_write: false,
    }
    .clamp(
        locks.browse_enabled,
        locks.shell_enabled,
        locks.reverse_enabled,
        locks.web_enabled,
    );

    TurnDecision {
        capability: Capability::Code,
        packs,
        skills: Vec::new(),
        context: ContextNeed {
            repo_map: true,
            diagnostics: true,
            git_status: true,
        },
        // Packs beyond the working set come from Classify-1, not from words
        // in the message. A failed call leaves this working set in place.
        confident: false,
    }
}

/// Match the entire message. A short command or a greeting followed by a task
/// still needs the normal workspace and tools.
pub fn greeting_or_identity(message: &str) -> bool {
    if message.len() > 96 {
        return false;
    }
    let normalized = message.to_ascii_lowercase();
    let words = normalized
        .split(|c: char| c.is_whitespace() || matches!(c, ',' | '!' | '?' | '.'))
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let rest = ["hello ", "hi ", "hey "]
        .iter()
        .find_map(|prefix| words.strip_prefix(prefix))
        .unwrap_or(&words);
    !rest.is_empty() && rest.split(" and ").all(|phrase| matches!(
        phrase,
        "hi" | "hello" | "hey" | "yo" | "thanks" | "thank you" | "how are you"
            | "who are you" | "what are you" | "what is your name" | "what's your name"
            | "what model are you" | "which model are you" | "what model are you using"
    ))
}

/// True when they asked for a plan document instead of the implementation.
/// Wording is the intent (a plan, and not "then build it"), not a fixed sentence.
pub fn wants_plan_document(message: &str) -> bool {
    let t = message.trim().to_ascii_lowercase();
    if t.contains("plan the test") {
        return false;
    }
    // "I plan to ship" is a future tense. "Make me a plan to add…" is a plan.
    let future_intent = (t.contains("plan to ") || t.contains("plan on "))
        && !t.contains("a plan")
        && !t.contains("the plan");
    if future_intent {
        return false;
    }
    if !t.contains("plan") {
        return false;
    }
    let also_build = t.contains("then implement")
        || t.contains("then build")
        || t.contains("then write the code")
        || t.contains("then code")
        || t.contains("and implement")
        || t.contains("and build");
    if also_build {
        return false;
    }
    let asks = t.contains(" a plan")
        || t.contains("the plan")
        || t.contains("short plan")
        || t.contains("test plan")
        || (t.contains("write") && t.contains("plan"))
        || (t.contains("draft") && t.contains("plan"))
        || (t.contains("outline") && t.contains("plan"))
        || t.contains("plan tool")
        || t.contains("save_plan");
    let holding_back = t.contains("don't")
        || t.contains("do not")
        || t.contains("dont ")
        || t.contains("without implementing")
        || t.contains("just a plan")
        || t.contains("plan only")
        || t.contains("only a plan");
    asks || holding_back
}

/// True when they asked for a defect pass, not an ordinary edit.
pub fn wants_adversarial_review(message: &str) -> bool {
    let t = message.to_ascii_lowercase();
    t.contains("review")
        || t.contains("what's wrong")
        || t.contains("what is wrong")
        || t.contains("what's broken")
        || t.contains("what is broken")
        || t.contains("look for bugs")
        || t.contains("defect")
        || t.contains("critique")
        || t.contains("second pass")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn social_only_turns_never_swallow_tasks_or_resume_commands() {
        for text in ["Hi!", "how are you and who are you", "Hey, what model are you?"] {
            assert!(greeting_or_identity(text));
        }
        for text in ["", "yes", "ok", "hey fix it", "Hi, and check git", "who are you calling?", "thanks and deploy", "hi <attached_image>"] {
            assert!(!greeting_or_identity(text), "{text}");
        }
    }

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
        assert!(!question.confident);
        assert_eq!(question.capability, Capability::Code);
    }

    #[test]
    fn a_lost_checkout_does_not_pick_tools_from_the_wording() {
        let decision = decide(
            "I just made some changes to my personal site and checked out master, but now I can't find those changes. Please help me find them and merge them into master.",
            None,
            Locks::default(),
            None,
        );
        let ordinary = decide("Fix the parser and run the tests", None, Locks::default(), None);
        assert_eq!(decision.packs, ordinary.packs);
        assert!(!decision.packs.git_write);
        assert!(decision.skills.is_empty());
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
        assert!(wants_plan_document("Make a test plan for the checkout"));
        assert!(wants_plan_document("Use the plan tool"));
        assert!(!wants_plan_document("Plan the tests and run them"));
        assert!(wants_plan_document(
            "Give me a short plan for the rename and don't make the change"
        ));
        assert!(!wants_plan_document("I plan to ship this tomorrow"));
        assert!(wants_plan_document(
            "make me a plan to add a html file to the repo"
        ));
        assert!(wants_adversarial_review("What's wrong with this file? Look for bugs."));
        assert!(!wants_adversarial_review("Add a hello file"));
    }
}
