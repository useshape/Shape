pub(crate) mod client;
pub(crate) mod credentials;
mod http_client;
mod oauth;
mod types;

pub use oauth::{handle_oauth_callback, start_oauth};
pub use types::*;

use client::McpClient as StdioClient;
use http_client::HttpMcpClient;
use oauth::get_token;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

enum ConnectedClient {
    Stdio(StdioClient),
    Http(HttpMcpClient),
}

impl ConnectedClient {
    fn tools(&self) -> &[McpToolInfo] {
        match self {
            ConnectedClient::Stdio(c) => &c.tools,
            ConnectedClient::Http(c) => &c.tools,
        }
    }

    fn last_error(&self) -> Option<String> {
        match self {
            ConnectedClient::Stdio(c) => c.last_error.clone(),
            ConnectedClient::Http(c) => c.last_error.clone(),
        }
    }

    fn call_tool(&mut self, name: &str, args: Value) -> Result<CallToolResult, String> {
        match self {
            ConnectedClient::Stdio(c) => c.call_tool(name, args),
            ConnectedClient::Http(c) => c.call_tool(name, args),
        }
    }
}

pub struct McpState {
    /// Per-server locks so a long tool call does not block status/sync/schema.
    clients: Mutex<HashMap<String, Arc<Mutex<ConnectedClient>>>>,
    configs: Mutex<Vec<McpServerConfig>>,
}

impl McpState {
    pub fn new() -> Self {
        Self {
            clients: Mutex::new(HashMap::new()),
            configs: Mutex::new(Vec::new()),
        }
    }

    fn connect_server(server: &McpServerConfig) -> Result<ConnectedClient, String> {
        if server.transport == McpTransport::Http {
            let url = server
                .url
                .as_ref()
                .filter(|u| !u.is_empty())
                .ok_or("HTTP MCP server missing url")?;
            if server.auth == McpAuthType::Oauth && get_token(&server.id).is_none() {
                return Err("NEEDS_AUTH".to_string());
            }
            let bearer = server
                .env
                .get("AUTHORIZATION")
                .or_else(|| server.env.get("Authorization"))
                .map(|v| {
                    let t = v.trim();
                    t.strip_prefix("Bearer ")
                        .or_else(|| t.strip_prefix("bearer "))
                        .unwrap_or(t)
                        .to_string()
                })
                .filter(|s| !s.is_empty());
            // Reached from async Tauri commands: `block_on` on a tokio worker panics
            // unless the worker is first moved to blocking mode via `block_in_place`.
            let rt = tokio::runtime::Handle::current();
            let auth = server.auth.clone();
            let client = tokio::task::block_in_place(|| {
                rt.block_on(HttpMcpClient::connect(
                    &server.id,
                    &server.name,
                    url,
                    auth,
                    bearer,
                    &server.headers,
                ))
            })?;
            return Ok(ConnectedClient::Http(client));
        }

        StdioClient::spawn(
            &server.id,
            &server.name,
            &server.command,
            &server.args,
            &server.env,
        )
        .map(ConnectedClient::Stdio)
    }

    pub fn sync_servers(&self, servers: Vec<McpServerConfig>) -> Result<Vec<McpStatusEntry>, String> {
        let mut clients = self.clients.lock().map_err(|e| e.to_string())?;
        {
            let mut configs = self.configs.lock().map_err(|e| e.to_string())?;
            // Toggling a tool changes policy only. Keep existing sessions alive.
            clients.retain(|id, _| {
                let old = configs.iter().find(|s| s.id == *id);
                let new = servers.iter().find(|s| s.id == *id);
                matches!((old, new), (Some(a), Some(b)) if b.enabled
                    && a.name == b.name && a.transport == b.transport
                    && a.command == b.command && a.args == b.args && a.env == b.env
                    && a.headers == b.headers && a.url == b.url && a.auth == b.auth
                    && a.oauth_client_id == b.oauth_client_id)
            });
            *configs = servers.clone();
        }

        let mut statuses = Vec::new();

        for server in servers {
            if !server.enabled {
                statuses.push(McpStatusEntry {
                    id: server.id.clone(),
                    name: server.name.clone(),
                    status: McpServerStatus::Disabled,
                    tool_count: 0,
                    error: None,
                    auth: server.auth.clone(),
                });
                continue;
            }

            if let Some(existing) = clients.get(&server.id) {
                let guard = existing.lock().map_err(|e| e.to_string())?;
                statuses.push(McpStatusEntry {
                    id: server.id,
                    name: server.name,
                    status: McpServerStatus::Connected,
                    tool_count: guard.tools().len(),
                    error: None,
                    auth: server.auth,
                });
                continue;
            }
            match Self::connect_server(&server) {
                Ok(client) => {
                    let tool_count = client.tools().len();
                    statuses.push(McpStatusEntry {
                        id: server.id.clone(),
                        name: server.name.clone(),
                        status: McpServerStatus::Connected,
                        tool_count,
                        error: client.last_error(),
                        auth: server.auth.clone(),
                    });
                    clients.insert(server.id.clone(), Arc::new(Mutex::new(client)));
                }
                Err(e) if e == "NEEDS_AUTH" => {
                    statuses.push(McpStatusEntry {
                        id: server.id.clone(),
                        name: server.name.clone(),
                        status: McpServerStatus::NeedsAuth,
                        tool_count: 0,
                        // Auth pending is not an error — UI shows a Sign in CTA.
                        error: None,
                        auth: server.auth.clone(),
                    });
                }
                Err(e) => {
                    statuses.push(McpStatusEntry {
                        id: server.id.clone(),
                        name: server.name.clone(),
                        status: McpServerStatus::Error,
                        tool_count: 0,
                        error: Some(e),
                        auth: server.auth.clone(),
                    });
                }
            }
        }

        Ok(statuses)
    }

    pub fn get_status(&self) -> Result<Vec<McpStatusEntry>, String> {
        let clients = self.clients.lock().map_err(|e| e.to_string())?;
        let configs = self.configs.lock().map_err(|e| e.to_string())?;

        Ok(configs
            .iter()
            .map(|cfg| {
                if !cfg.enabled {
                    return McpStatusEntry {
                        id: cfg.id.clone(),
                        name: cfg.name.clone(),
                        status: McpServerStatus::Disabled,
                        tool_count: 0,
                        error: None,
                        auth: cfg.auth.clone(),
                    };
                }
                if let Some(client) = clients.get(&cfg.id) {
                    let guard = client.lock().unwrap_or_else(|e| e.into_inner());
                    McpStatusEntry {
                        id: cfg.id.clone(),
                        name: cfg.name.clone(),
                        status: McpServerStatus::Connected,
                        tool_count: guard.tools().len(),
                        // Don't surface last tool-call failures as connection errors.
                        error: None,
                        auth: cfg.auth.clone(),
                    }
                } else if cfg.transport == McpTransport::Http
                    && cfg.auth == McpAuthType::Oauth
                    && get_token(&cfg.id).is_none()
                {
                    McpStatusEntry {
                        id: cfg.id.clone(),
                        name: cfg.name.clone(),
                        status: McpServerStatus::NeedsAuth,
                        tool_count: 0,
                        error: None,
                        auth: cfg.auth.clone(),
                    }
                } else if cfg.transport == McpTransport::Http
                    && cfg.auth == McpAuthType::Oauth
                    && get_token(&cfg.id).is_some()
                {
                    // Sign-in already saved a token. Show that even if the client
                    // has not been inserted into the live map yet.
                    McpStatusEntry {
                        id: cfg.id.clone(),
                        name: cfg.name.clone(),
                        status: McpServerStatus::Connected,
                        tool_count: 0,
                        error: None,
                        auth: cfg.auth.clone(),
                    }
                } else {
                    McpStatusEntry {
                        id: cfg.id.clone(),
                        name: cfg.name.clone(),
                        status: McpServerStatus::Error,
                        tool_count: 0,
                        error: Some("Not connected".to_string()),
                        auth: cfg.auth.clone(),
                    }
                }
            })
            .collect())
    }

    pub fn all_tools(&self) -> Result<Vec<McpToolInfo>, String> {
        let clients = self.clients.lock().map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for client in clients.values() {
            let guard = client.lock().map_err(|e| e.to_string())?;
            out.extend(guard.tools().iter().cloned());
        }
        Ok(out)
    }

    #[allow(dead_code)]
    pub fn tools_as_openai_schema(&self) -> Result<Vec<Value>, String> {
        let tools = self.all_tools()?;
        let configs = self.configs.lock().map_err(|e| e.to_string())?;
        let disabled: HashMap<&str, &Vec<String>> = configs
            .iter()
            .map(|c| (c.id.as_str(), &c.disabled_tools))
            .collect();
        Ok(tools
            .into_iter()
            .filter(|t| {
                !disabled
                    .get(t.server_id.as_str())
                    .map(|list| list.iter().any(|n| n == &t.name))
                    .unwrap_or(false)
            })
            .map(|t| {
                json!({
                    "type": "function",
                    "function": {
                        "name": t.qualified_name,
                        "description": format!("[MCP: {}] {}", t.server_name, t.description),
                        "parameters": t.input_schema,
                    }
                })
            })
            .collect())
    }

    /// Page of MCP tools for `mcp_search`. Schemas stay out of the cached prefix.
    pub fn search_catalog(&self, query: &str, offset: usize, limit: usize) -> Result<String, String> {
        let mut tools = self.all_tools()?;
        let hints: HashMap<String, String> = {
            let configs = self.configs.lock().map_err(|e| e.to_string())?;
            tools.retain(|tool| configs.iter().any(|config| {
                config.id == tool.server_id && config.enabled && !config.disabled_tools.contains(&tool.name)
            }));
            configs
                .iter()
                .filter_map(|c| {
                    let hint = c.skill_hint.as_ref()?.trim();
                    if hint.is_empty() {
                        None
                    } else {
                        Some((c.id.clone(), hint.to_string()))
                    }
                })
                .collect()
        };
        Ok(page_tool_catalog(&tools, query, offset, limit, &hints))
    }

    pub fn call_tool(&self, qualified_name: &str, args_json: &str) -> Result<String, String> {
        let args: Value = serde_json::from_str(args_json)
            .map_err(|e| format!("Invalid MCP tool arguments JSON: {}", e))?;

        // Resolve the target client under the map lock, then drop it before the
        // network/stdio round-trip so status/sync/schema are not blocked.
        let target = {
            let clients = self.clients.lock().map_err(|e| e.to_string())?;
            let configs = self.configs.lock().map_err(|e| e.to_string())?;
            let mut found = None;
            for client in clients.values() {
                let guard = client.lock().map_err(|e| e.to_string())?;
                if let Some(tool) = guard
                    .tools()
                    .iter()
                    .find(|t| t.qualified_name == qualified_name)
                {
                    let blocked = configs
                        .iter()
                        .find(|c| c.id == tool.server_id)
                        .map(|c| c.disabled_tools.iter().any(|n| n == &tool.name))
                        .unwrap_or(false);
                    if blocked {
                        return Err(format!(
                            "MCP tool is disabled in Directory: {}",
                            qualified_name
                        ));
                    }
                    found = Some((Arc::clone(client), tool.name.clone()));
                    break;
                }
            }
            found
        };

        let Some((client, name)) = target else {
            return Err(format!("Unknown MCP tool: {}", qualified_name));
        };

        let mut guard = client.lock().map_err(|e| e.to_string())?;
        let result = guard.call_tool(&name, args)?;
        let text = result
            .content
            .into_iter()
            .filter_map(|c| match c {
                ToolContent::Text { text } => Some(text),
            })
            .collect::<Vec<_>>()
            .join("\n");
        if result.is_error {
            return Err(text);
        }
        Ok(text)
    }

    pub fn restart_server(&self, server_id: &str) -> Result<McpStatusEntry, String> {
        let configs = self.configs.lock().map_err(|e| e.to_string())?;
        let server = configs
            .iter()
            .find(|s| s.id == server_id)
            .cloned()
            .ok_or_else(|| "Server not found".to_string())?;
        drop(configs);

        let mut clients = self.clients.lock().map_err(|e| e.to_string())?;
        clients.remove(server_id);

        if !server.enabled {
            return Ok(McpStatusEntry {
                id: server.id,
                name: server.name,
                status: McpServerStatus::Disabled,
                tool_count: 0,
                error: None,
                auth: server.auth.clone(),
            });
        }

        match Self::connect_server(&server) {
            Ok(client) => {
                let entry = McpStatusEntry {
                    id: server.id.clone(),
                    name: server.name.clone(),
                    status: McpServerStatus::Connected,
                    tool_count: client.tools().len(),
                    error: client.last_error(),
                    auth: server.auth.clone(),
                };
                clients.insert(server.id, Arc::new(Mutex::new(client)));
                Ok(entry)
            }
            Err(e) if e == "NEEDS_AUTH" => Ok(McpStatusEntry {
                id: server.id,
                name: server.name,
                status: McpServerStatus::NeedsAuth,
                tool_count: 0,
                error: None,
                auth: server.auth.clone(),
            }),
            Err(e) => Ok(McpStatusEntry {
                id: server.id,
                name: server.name,
                status: McpServerStatus::Error,
                tool_count: 0,
                error: Some(e),
                auth: server.auth.clone(),
            }),
        }
    }

    pub async fn start_server_oauth(&self, server_id: &str) -> Result<String, String> {
        let (server_id_owned, url, client_id) = {
            let configs = self.configs.lock().map_err(|e| e.to_string())?;
            let server = configs
                .iter()
                .find(|s| s.id == server_id)
                .cloned()
                .ok_or_else(|| "Server not found".to_string())?;
            let url = server
                .url
                .as_ref()
                .ok_or("HTTP MCP server missing url")?
                .clone();
            let client_id = server.oauth_client_id.clone();
            (server.id, url, client_id)
        };
        start_oauth(&server_id_owned, &url, client_id.as_deref()).await
    }
}

/// One `tools/list` page. `nextCursor` means another page exists.
pub(crate) fn tools_list_page(page: &Value) -> (Vec<Value>, Option<String>) {
    let tools = page
        .get("tools")
        .and_then(|t| t.as_array())
        .cloned()
        .unwrap_or_default();
    let cursor = page
        .get("nextCursor")
        .and_then(|c| c.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    (tools, cursor)
}

pub(crate) fn parse_mcp_tool(
    server_id: &str,
    server_name: &str,
    qualifier: &str,
    tool: &Value,
) -> Option<McpToolInfo> {
    let name = tool.get("name")?.as_str()?.to_string();
    let description = tool
        .get("description")
        .and_then(|d| d.as_str())
        .unwrap_or("")
        .to_string();
    let input_schema = tool
        .get("inputSchema")
        .cloned()
        .unwrap_or(json!({"type": "object"}));
    Some(McpToolInfo {
        server_id: server_id.to_string(),
        server_name: server_name.to_string(),
        name: name.clone(),
        qualified_name: format!(
            "mcp_{}_{}",
            client::sanitize_name(qualifier),
            client::sanitize_name(&name)
        ),
        description,
        input_schema,
    })
}

pub fn page_tool_catalog(
    tools: &[McpToolInfo],
    query: &str,
    offset: usize,
    limit: usize,
    hints: &HashMap<String, String>,
) -> String {
    let limit = limit.clamp(1, 25);
    let q = query.trim().to_ascii_lowercase();
    let terms: Vec<_> = q.split(|c: char| !c.is_alphanumeric()).filter(|s| !s.is_empty()).collect();
    let mut ranked = Vec::new();
    for tool in tools {
        let name = tool.qualified_name.to_ascii_lowercase();
        let short = tool.name.to_ascii_lowercase();
        let server = tool.server_name.to_ascii_lowercase();
        let description = tool.description.to_ascii_lowercase();
        let mut score = if q == name || q == short { 1000 } else { 0 };
        let matches = terms.iter().all(|&term| {
            score += if short.contains(term) { 8 }
                else if server.contains(term) || name.contains(term) { 5 }
                else if description.contains(term) { 1 }
                else { return false };
            true
        });
        if matches { ranked.push((score, tool)); }
    }
    ranked.sort_by(|(a, left), (b, right)| b.cmp(a).then_with(|| left.qualified_name.cmp(&right.qualified_name)));
    let matched: Vec<_> = ranked.into_iter().map(|(_, tool)| tool).collect();
    let total = matched.len();
    if total == 0 {
        return format!(
            "No connected MCP tools matched. {} tools are connected. Broaden the query, or pass an empty query and page with offset.",
            tools.len()
        );
    }
    let offset = offset.min(total);
    let end = (offset + limit).min(total);
    let next = if end < total { end.to_string() } else { "none".into() };
    let mut out = format!("matched: {total}\nshowing: {offset}-{end}\nnext_offset: {next}\n");
    let mut hinted = std::collections::HashSet::new();
    for tool in &matched[offset..end] {
        let schema = serde_json::to_string(&tool.input_schema).unwrap_or_else(|_| "{}".into());
        let schema = if schema.chars().count() > 1_200 {
            let head: String = schema.chars().take(1_200).collect();
            format!("{head}…")
        } else {
            schema
        };
        let guidance = if hinted.insert(tool.server_id.clone()) {
            hints
                .get(&tool.server_id)
                .map(|hint| format!("\nguidance: {hint}"))
                .unwrap_or_default()
        } else {
            String::new()
        };
        out.push_str(&format!(
            "name: {}\nserver: {}\n{}{guidance}\nargs: {}\n---\n",
            tool.qualified_name,
            tool.server_name,
            tool.description.trim(),
            schema
        ));
    }
    if end < total {
        out.push_str(&format!(
            "{} tools matched and were not in this page. Call mcp_search again with offset {end}.\n",
            total - end
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(i: usize) -> McpToolInfo {
        McpToolInfo {
            server_id: "srv".into(),
            server_name: "Server".into(),
            name: format!("tool{i}"),
            qualified_name: format!("mcp_server_tool{i}"),
            description: format!("does thing {i}"),
            input_schema: json!({"type": "object"}),
        }
    }

    #[test]
    fn tool_pages_keep_every_tool() {
        let page1 = json!({"tools": [{"name": "alpha", "description": "one", "inputSchema": {}}], "nextCursor": "c2"});
        let page2 = json!({"tools": [{"name": "beta", "description": "two", "inputSchema": {}}]});
        let (first, cursor) = tools_list_page(&page1);
        let (second, done) = tools_list_page(&page2);
        assert_eq!(cursor.as_deref(), Some("c2"));
        assert!(done.is_none());
        let mut raw = first;
        raw.extend(second);
        let infos: Vec<_> = raw
            .iter()
            .filter_map(|tool| parse_mcp_tool("srv", "Server", "Server", tool))
            .collect();
        assert_eq!(infos.len(), 2);
        assert!(infos.iter().any(|t| t.name == "alpha"));
        assert!(infos.iter().any(|t| t.name == "beta"));
    }

    #[test]
    fn ranks_actions_across_server_and_schema_words() {
        let mut send = sample(2);
        send.name = "send_message".into();
        send.qualified_name = "mcp_server_send_message".into();
        let mut other = sample(1);
        other.description = "List messages after send".into();
        let result = page_tool_catalog(&[other, send], "server send message", 0, 1, &HashMap::new());
        assert!(result.contains("name: mcp_server_send_message"));
        assert!(result.contains("matched: 2"));
        assert!(!result.contains("mcp_server_tool1"));
    }

    #[test]
    fn catalog_pages_cover_every_match() {
        let tools: Vec<_> = (0..10).map(sample).collect();
        let hints = HashMap::new();
        let mut seen = Vec::new();
        let mut offset = 0usize;
        for _ in 0..5 {
            let page = page_tool_catalog(&tools, "", offset, 4, &hints);
            seen.push(page.clone());
            if page.contains("next_offset: none") {
                break;
            }
            let line = page.lines().find(|l| l.starts_with("next_offset:")).unwrap();
            offset = line.trim_start_matches("next_offset: ").trim().parse().unwrap();
        }
        let all = seen.join("\n");
        for i in 0..10 {
            assert!(all.contains(&format!("mcp_server_tool{i}")), "missing tool{i}\n{all}");
        }
        assert!(seen.last().unwrap().contains("next_offset: none"));
        assert!(seen[0].contains("matched: 10"));
        assert!(seen[0].contains("were not in this page"));
    }
}
