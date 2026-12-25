use std::time::Duration;

use serde_json::{json, Value};

fn strip_urls(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    loop {
        let http = rest.find("http://");
        let https = rest.find("https://");
        let idx = match (http, https) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        let Some(i) = idx else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..i]);
        let after = &rest[i..];
        let end = after
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ')' | '<' | '>' | ']' | ','))
            .unwrap_or(after.len());
        rest = &after[end..];
    }
    out
}

fn sanitize_plugin_error(raw: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(raw) {
        if let Some(e) = v.get("error").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            return strip_urls(e).chars().take(240).collect();
        }
        if let Some(e) = v.get("message").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            return strip_urls(e).chars().take(240).collect();
        }
    }
    let cleaned = strip_urls(raw);
    let first = cleaned.lines().next().unwrap_or("Plugin request failed.").trim();
    if first.is_empty() {
        "Plugin request failed.".to_string()
    } else {
        first.chars().take(240).collect()
    }
}

static PLUGIN_CLIENT: std::sync::LazyLock<reqwest::Client> = std::sync::LazyLock::new(reqwest::Client::new);

pub(crate) async fn plugin_request(
    method: &str,
    path: &str,
    access_token: &str,
    body: Option<Value>,
    turn_id: Option<&str>,
    conversation_id: Option<&str>,
) -> Result<Value, String> {
    if access_token.trim().is_empty() {
        return Err("Sign in to Shape to use plugins.".into());
    }
    let base = crate::core::website_url::shape_website_base();
    let url = format!("{}{}", base.trim_end_matches('/'), path);

    let client = &*PLUGIN_CLIENT;
    let mut req = match method {
        "POST" => client.post(&url),
        _ => client.get(&url),
    };
    req = req
        .timeout(Duration::from_secs(120))
        .header("Authorization", format!("Bearer {}", access_token))
        .header("Content-Type", "application/json");
    if let Some(turn_id) = turn_id.filter(|s| !s.is_empty()) {
        req = req.header("X-Shape-Turn-Id", turn_id);
    }
    if let Some(conversation_id) = conversation_id.filter(|s| !s.is_empty()) {
        req = req.header("X-Shape-Conversation-Id", conversation_id);
    }
    if let Some(body) = body {
        req = req.json(&body);
    }

    let resp = req
        .send()
        .await
        .map_err(|_| "Plugin request failed.".to_string())?;

    if resp.status().as_u16() == 401 {
        return Err("Sign in to Shape to use plugins.".to_string());
    }
    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(sanitize_plugin_error(&text));
    }
    resp.json::<Value>()
        .await
        .map_err(|_| "Failed to parse plugin response.".to_string())
}

pub async fn execute_plugin_list(access_token: &str) -> String {
    match plugin_request("GET", "/api/plugins/connected", access_token, None, None, None).await {
        Ok(data) => connected_plugins(&data),
        Err(e) => format!("ERROR: Could not check connected plugins. {e}"),
    }
}

fn connected_plugins(data: &Value) -> String {
    if data.get("configured") == Some(&json!(false)) {
        return "Plugins are not configured on the Shape server.".into();
    }
    let Some(plugins) = data.get("connected").and_then(Value::as_array) else {
        return "ERROR: Could not read the list of connected plugins.".into();
    };
    if plugins.is_empty() {
        return "No connected plugins.".into();
    }
    let mut names = Vec::new();
    for plugin in plugins {
        let name = plugin.get("toolkit").and_then(Value::as_str).map(str::trim);
        let Some(name) = name.filter(|name| !name.is_empty()) else {
            return "ERROR: Could not read the list of connected plugins.".into();
        };
        names.push(name);
    }
    names.join(", ")
}

pub async fn execute_plugin_tools(toolkit: &str, query: Option<&str>, access_token: &str) -> String {
    let mut path = format!(
        "/api/plugins/tools?toolkit={}",
        urlencoding::encode(toolkit)
    );
    if let Some(q) = query.filter(|s| !s.is_empty()) {
        path.push_str("&query=");
        path.push_str(&urlencoding::encode(q));
    }
    match plugin_request("GET", &path, access_token, None, None, None).await {
        Ok(data) => serde_json::to_string(&data).unwrap_or_else(|_| "{}".to_string()),
        Err(e) => e,
    }
}

pub async fn execute_plugin_search(
    query: &str,
    access_token: &str,
    turn_id: Option<&str>,
    conversation_id: Option<&str>,
) -> String {
    let path = format!("/api/plugins/search?query={}", urlencoding::encode(query));
    match plugin_request("GET", &path, access_token, None, turn_id, conversation_id).await {
        Ok(data) => {
            if let Some(answer) = data
                .get("answer")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                return answer.to_string();
            }
            let mut rec = data
                .get("recommended")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if rec.is_empty() {
                rec = data
                    .get("tools")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|t| t.get("slug"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
            }
            let connected = data
                .get("connected")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default();
            if rec.is_empty() && connected.is_empty() {
                return "No plugins are connected. Call plugin_connect with the app toolkit (gmail, slack, googlecalendar, …). Do not send them to Settings."
                    .to_string();
            }
            if rec.is_empty() {
                return format!(
                    "Connected: {connected}. No action matched that request. Do not say the app is disconnected."
                );
            }
            let rec_args = data
                .get("tools")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter().find(|t| t.get("slug").and_then(|s| s.as_str()) == Some(rec.as_str()))
                })
                .and_then(|t| t.get("args"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let mut lines = vec![
                format!("Connected: {connected}."),
                format!("plugin_run now: slug={rec} arguments={{{rec_args}}}"),
                "Use the arguments listed for that slug. Reuse this slug for that action.".to_string(),
            ];
            if let Some(arr) = data.get("tools").and_then(|v| v.as_array()) {
                let (shown, omitted) = plugin_slug_lines(arr, 5);
                lines.extend(shown);
                if omitted > 0 {
                    lines.push(format!(
                        "{omitted} more slugs were ranked lower. plugin_run {rec}."
                    ));
                }
            }
            lines.join("\n")
        }
        Err(e) => e,
    }
}

pub async fn execute_plugin_run(
    slug: &str,
    arguments: &Value,
    access_token: &str,
    turn_id: Option<&str>,
    conversation_id: Option<&str>,
    task: Option<&str>,
) -> String {
    let mut body = json!({ "slug": slug, "arguments": arguments });
    if let Some(task) = task.filter(|s| !s.is_empty()) {
        body["task"] = json!(task.chars().take(2000).collect::<String>());
    }
    match plugin_request(
        "POST",
        "/api/plugins/execute",
        access_token,
        Some(body),
        turn_id,
        conversation_id,
    )
    .await
    {
        Ok(data) => {
            if let Some(s) = data.get("result").and_then(|v| v.as_str()) {
                return s.to_string();
            }
            serde_json::to_string(&data).unwrap_or_else(|_| "{}".to_string())
        }
        Err(e) => e,
    }
}

pub async fn fetch_gate(
    access_token: &str,
    body: Value,
    turn_id: Option<&str>,
    conversation_id: Option<&str>,
) -> Value {
    if access_token.trim().is_empty() {
        return json!({});
    }
    let base = crate::core::website_url::shape_website_base();
    let url = format!("{}/api/agent/gate", base.trim_end_matches('/'));
    let mut req = PLUGIN_CLIENT.post(&url)
        .timeout(Duration::from_millis(2500))
        .header("Authorization", format!("Bearer {}", access_token))
        .header("Content-Type", "application/json")
        .json(&body);
    if let Some(turn_id) = turn_id.filter(|s| !s.is_empty()) {
        req = req.header("X-Shape-Turn-Id", turn_id);
    }
    if let Some(conversation_id) = conversation_id.filter(|s| !s.is_empty()) {
        req = req.header("X-Shape-Conversation-Id", conversation_id);
    }
    match req.send().await {
        Ok(resp) if resp.status().is_success() => resp.json::<Value>().await.unwrap_or_else(|_| json!({})),
        _ => json!({}),
    }
}

pub fn gate_action(body: &Value) -> &str {
    body.get("action").and_then(|v| v.as_str()).unwrap_or("")
}

pub(crate) fn plugin_slug_lines(tools: &[Value], limit: usize) -> (Vec<String>, usize) {
    let rows: Vec<String> = tools
        .iter()
        .filter_map(|t| {
            let slug = t.get("slug").and_then(|v| v.as_str()).filter(|s| !s.is_empty())?;
            let args = t.get("args").and_then(|v| v.as_str()).unwrap_or("");
            let p = t.get("p").and_then(|v| v.as_f64()).unwrap_or(0.0);
            Some(format!("- {slug} args={{{args}}} p={p:.2}"))
        })
        .collect();
    let shown = rows.len().min(limit);
    let omitted = rows.len().saturating_sub(shown);
    (rows.into_iter().take(shown).collect(), omitted)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugin_list_distinguishes_no_connections_from_an_unavailable_list() {
        let data = json!({"connected": [{"toolkit": "gmail"}, {"toolkit": "slack"}]});
        assert_eq!(connected_plugins(&data), "gmail, slack");
        assert_eq!(connected_plugins(&json!({"connected": []})), "No connected plugins.");
        assert!(connected_plugins(&json!({"configured": false})).contains("not configured"));
        assert!(connected_plugins(&json!({})).starts_with("ERROR"));
        assert!(connected_plugins(&json!({"connected": [{}]})).starts_with("ERROR"));
    }

    #[test]
    fn plugin_search_reports_slugs_past_the_page() {
        let tools: Vec<Value> = (0..8)
            .map(|i| json!({"slug": format!("ACTION_{i}"), "args": "", "p": 0.5}))
            .collect();
        let (lines, omitted) = plugin_slug_lines(&tools, 6);
        assert_eq!(lines.len(), 6);
        assert_eq!(omitted, 2);
        assert!(lines.iter().any(|line| line.contains("ACTION_0")));
        assert!(!lines.iter().any(|line| line.contains("ACTION_7")));
        let (all, none) = plugin_slug_lines(&tools, 40);
        assert_eq!(all.len(), 8);
        assert_eq!(none, 0);
    }
}
