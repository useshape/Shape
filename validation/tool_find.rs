//! The router does not guess packs from wording. These prompts are deliberately
//! odd, and none of them are special-cased in `decide`. The model is supposed
//! to read `deferred_pack_guide` and call `load_tools`.

use super::decide::{decide, Locks, TurnDecision};
use super::model_router::ModelFamily;
use super::tools::schema::{self, SteerPacks};

/// One vague ask, the pack that can do it, and a tool that pack must expose.
const ASKS: &[(&str, &str, &str)] = &[
    (
        "wander through that signup flow and tap the weird button",
        "browse",
        "browse",
    ),
    (
        "scribble a cat in a hat for the empty state",
        "media",
        "generate_image",
    ),
    (
        "commit this and push it up",
        "git",
        "git_commit",
    ),
    (
        "ping the team channel and say the build finished",
        "plugins",
        "plugin_search",
    ),
    (
        "where does the title get decided in this pile of code",
        "explore",
        "search_codebase",
    ),
];

fn decision(message: &str) -> TurnDecision {
    let mut locks = Locks::default();
    locks.reverse_enabled = true;
    decide(message, None, locks, None)
}

fn steer_of(decision: &TurnDecision) -> SteerPacks {
    SteerPacks {
        workspace: decision.packs.workspace,
        plugins: decision.packs.plugins,
        browse: decision.packs.browse,
        web: decision.packs.web,
        git: decision.packs.git,
        terminal: decision.packs.terminal,
        media: decision.packs.media,
        reverse: decision.packs.reverse,
        mods: decision.packs.mods,
        explore: decision.packs.explore,
        git_write: decision.packs.git_write,
        hint: String::new(),
    }
}

fn tool_names(steer: &SteerPacks) -> Vec<String> {
    schema::listed_tool_names(&schema::assemble_tools(
        ModelFamily::OpenAi,
        steer,
        "Code",
        false,
    ))
}

fn pack_on(steer: &mut SteerPacks, pack: &str) {
    match pack {
        "browse" => steer.browse = true,
        "media" => steer.media = true,
        "git" => {
            steer.git = true;
            steer.git_write = true;
        },
        "plugins" => steer.plugins = true,
        "explore" => steer.explore = true,
        other => panic!("unknown pack {other}"),
    }
}

#[test]
fn vague_asks_are_not_hardcoded_into_the_router() {
    let router = include_str!("../src-tauri/src/agent/decide.rs");
    for (prompt, pack, tool) in ASKS {
        assert!(
            !router.contains(prompt),
            "router contains the validation prompt: {prompt}"
        );
        let decided = decision(prompt);
        let names = tool_names(&steer_of(&decided));
        assert!(
            !names.iter().any(|name| name == tool),
            "{pack} tool {tool} was preloaded for {prompt:?}"
        );
        assert!(
            names.iter().any(|name| name == "load_tools"),
            "load_tools missing for {prompt:?}"
        );
    }
}

#[test]
fn the_guide_describes_each_pack_and_loading_it_exposes_the_tool() {
    let guide = schema::deferred_pack_guide().to_ascii_lowercase();
    assert!(guide.contains("before you say you cannot"));
    for (prompt, pack, tool) in ASKS {
        assert!(guide.contains(pack), "guide never mentions {pack}");
        let mut steer = steer_of(&decision(prompt));
        pack_on(&mut steer, pack);
        let names = tool_names(&steer);
        assert!(
            names.iter().any(|name| name == tool),
            "load_tools({pack}) did not expose {tool}"
        );
    }
}
