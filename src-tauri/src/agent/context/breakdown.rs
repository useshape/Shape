//! Estimated context-window composition for usage analytics.
//!
//! Token counts use the same chars/4 heuristic as repo_map. These are explanatory
//! and may not sum exactly to provider `prompt_tokens`.

use crate::agent::context::repo_map::estimate_tokens;
use serde_json::{json, Value};

/// Parse a display context window like "200K" / "1M" into a token count.
pub fn parse_context_window_label(label: &str) -> Option<u64> {
    let s = label.trim().to_uppercase();
    if s.is_empty() {
        return None;
    }
    if let Some(num) = s.strip_suffix('M') {
        let n: f64 = num.trim().parse().ok()?;
        return Some((n * 1_000_000.0) as u64);
    }
    if let Some(num) = s.strip_suffix('K') {
        let n: f64 = num.trim().parse().ok()?;
        return Some((n * 1_000.0) as u64);
    }
    s.parse::<u64>().ok()
}

/// Best-effort context limit for known model ids (mirrors website catalog labels).
pub fn context_limit_for_model(model: &str) -> Option<u64> {
    let m = model.to_ascii_lowercase();
    let label = if m == crate::agent::model_router::MODEL_FAST || m == "auto" {
        "1M"
    } else if m.contains("haiku") || m.contains("mini") {
        "200K"
    } else if m.contains("gemini") && m.contains("flash") {
        "1M"
    } else if m.contains("gemini") {
        "2M"
    } else if m.contains("gpt-5") || m.contains("o3") || m.contains("o4") {
        "1M"
    } else if m.contains("claude") || m.contains("sonnet") || m.contains("opus") {
        "1M"
    } else if m.contains("deepseek") {
        "128K"
    } else {
        "200K"
    };
    parse_context_window_label(label)
}

fn tokens_of(text: &str) -> u64 {
    estimate_tokens(text) as u64
}

fn tokens_of_json(value: &Value) -> u64 {
    tokens_of(&value.to_string())
}

fn content_tokens(message: &Value) -> u64 {
    match message.get("content") {
        Some(Value::String(text)) => tokens_of(text),
        // Count text only. The provider accounts for images in prompt_tokens.
        Some(Value::Array(parts)) => parts.iter()
            .filter_map(|part| part.get("text")?.as_str()).map(tokens_of).sum(),
        _ => 0,
    }
}

/// Measure the outgoing prompt, including the handover, instead of serializing
/// the on-disk transcript (which includes stats, tool markup and images).
pub fn build_context_breakdown(
    messages: &[Value],
    rules: &str,
    project_context: &str,
    tools: &[Value],
    summarized: Option<&str>,
    model: &str,
    catalog_window: Option<&str>,
) -> Value {
    let system_total = messages.first().map(content_tokens).unwrap_or(0);
    let rules_tokens = tokens_of(rules).min(system_total);
    let system = system_total - rules_tokens;
    let project_context_tokens = tokens_of(project_context);
    let tools_tokens: u64 = tools.iter().map(tokens_of_json).sum();
    let history: u64 = messages.iter().skip(1).map(content_tokens).sum();
    let summarized_tokens = summarized.map(tokens_of).unwrap_or(0);
    let conversation = history.saturating_sub(summarized_tokens + project_context_tokens);

    let estimated_total = system
        + rules_tokens
        + project_context_tokens
        + tools_tokens
        + conversation
        + summarized_tokens;

    let mut obj = json!({
        "system": system,
        "rules": rules_tokens,
        "mode": 0,
        "projectContext": project_context_tokens,
        "tools": tools_tokens,
        "conversation": conversation,
        "summarized": summarized_tokens,
        "estimatedTotal": estimated_total,
    });
    if let Some(limit) = catalog_window.and_then(parse_context_window_label)
        .filter(|n| *n > 0).or_else(|| context_limit_for_model(model)) {
        obj["contextLimit"] = json!(limit);
    }
    obj
}

/// The final request includes tool results and any mid-turn steering. A
/// conversation's context window is one prompt, not the sum of every round.
pub fn reconcile_prompt_usage(breakdown: &mut Value, prompt_tokens: usize) {
    let actual = prompt_tokens as u64;
    if actual == 0 {
        return;
    }
    let estimated = breakdown["estimatedTotal"].as_u64().unwrap_or(0);
    let mut remaining = actual;
    for key in ["system", "rules", "projectContext", "tools", "summarized"] {
        let mut count = breakdown[key].as_u64().unwrap_or(0);
        if estimated > actual {
            count = count.saturating_mul(actual) / estimated;
        }
        breakdown[key] = json!(count.min(remaining));
        remaining = remaining.saturating_sub(count);
    }
    breakdown["conversation"] = json!(remaining);
    breakdown["estimatedTotal"] = json!(actual);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_window_labels() {
        assert_eq!(parse_context_window_label("200K"), Some(200_000));
        assert_eq!(parse_context_window_label("1M"), Some(1_000_000));
        assert_eq!(parse_context_window_label("2M"), Some(2_000_000));
    }

    #[test]
    fn breakdown_sums_buckets() {
        let tools = vec![json!({"type":"function","function":{"name":"ls"}})];
        let mut v = build_context_breakdown(
            &[
                json!({"role":"system","content":"system text here rules"}),
                json!({"role":"user","content":"hi old summary project ctx"}),
            ],
            "rules",
            "project ctx",
            &tools,
            Some("old summary"),
            "anthropic/claude-sonnet-4.6",
            Some("1.05M"),
        );
        assert!(v["system"].as_u64().unwrap() > 0);
        assert!(v["tools"].as_u64().unwrap() > 0);
        assert!(v["estimatedTotal"].as_u64().unwrap() > 0);
        assert_eq!(v["contextLimit"].as_u64(), Some(1_050_000));
        let estimate = v["estimatedTotal"].as_u64().unwrap();
        // Summary and project context are already part of the user payload.
        assert_eq!(estimate, 6 + 7 + v["tools"].as_u64().unwrap());
        reconcile_prompt_usage(&mut v, 0);
        assert_eq!(v["estimatedTotal"], estimate);
        for count in [42, 620, 9] {
            reconcile_prompt_usage(&mut v, count);
            assert_eq!(v["estimatedTotal"], count);
            let total: u64 = ["conversation", "summarized", "projectContext", "tools", "rules", "system"]
                .iter().map(|k| v[*k].as_u64().unwrap()).sum();
            assert_eq!(total, count as u64);
        }
        assert_eq!(context_limit_for_model(crate::agent::model_router::MODEL_FAST), Some(1_000_000));
    }

    #[test]
    fn binary_pixels_are_not_prompt_text() {
        let message = json!({"role":"user","content":[
            {"type":"text","text":"look"},
            {"type":"image_url","image_url":{"url":"x".repeat(100_000)}}
        ]});
        assert_eq!(content_tokens(&message), 1);
    }
}
