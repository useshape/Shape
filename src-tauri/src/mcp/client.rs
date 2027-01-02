use crate::mcp::types::{CallToolResult, McpToolInfo, ToolContent};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(windows)]
use std::os::windows::process::CommandExt;

static REQUEST_ID: AtomicU64 = AtomicU64::new(1);

// MCP stdio uses one JSON message per line. Also accept length-prefixed replies
// from older bridges, and skip non-JSON startup output.
fn read_message(reader: &mut impl BufRead) -> std::io::Result<Option<Value>> {
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            return Ok(None);
        }
        if let Some(size) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            let Ok(bytes) = size.trim().parse::<usize>() else { continue };
            while !line.trim().is_empty() {
                line.clear();
                if reader.read_line(&mut line)? == 0 {
                    return Ok(None);
                }
            }
            reader.take(bytes as u64).read_to_string(&mut line)?;
        }
        if let Ok(value) = serde_json::from_str(line.trim()) {
            return Ok(Some(value));
        }
    }
}

pub struct McpClient {
    pub server_id: String,
    pub server_name: String,
    child: Child,
    stdin: Arc<Mutex<std::process::ChildStdin>>,
    pending: Arc<Mutex<HashMap<u64, std::sync::mpsc::Sender<Value>>>>,
    reader_handle: Option<std::thread::JoinHandle<()>>,
    pub tools: Vec<McpToolInfo>,
    pub last_error: Option<String>,
}

impl McpClient {
    pub fn spawn(
        server_id: &str,
        server_name: &str,
        command: &str,
        args: &[String],
        env: &HashMap<String, String>,
    ) -> Result<Self, String> {
        #[cfg(windows)]
        let command = match command {
            "npx" => "npx.cmd",
            "npm" => "npm.cmd",
            "pnpm" => "pnpm.cmd",
            "yarn" => "yarn.cmd",
            other => other,
        };
        let mut cmd = Command::new(command);
        cmd.args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        for (k, v) in env {
            cmd.env(k, v);
        }

        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW

        let mut child = cmd.spawn().map_err(|e| format!("Failed to spawn MCP server: {}", e))?;
        let stdin = child.stdin.take().ok_or("No stdin")?;
        let stdout = child.stdout.take().ok_or("No stdout")?;

        let stdin = Arc::new(Mutex::new(stdin));
        let pending: Arc<Mutex<HashMap<u64, std::sync::mpsc::Sender<Value>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let pending_reader = pending.clone();

        let reader_handle = std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            while let Ok(Some(val)) = read_message(&mut reader) {
                if let Some(id) = val.get("id").and_then(|v| v.as_u64()) {
                    if let Ok(mut map) = pending_reader.lock() {
                        if let Some(tx) = map.remove(&id) {
                            let _ = tx.send(val);
                        }
                    }
                }
            }
            if let Ok(mut map) = pending_reader.lock() {
                map.clear();
            }
        });

        let mut client = Self {
            server_id: server_id.to_string(),
            server_name: server_name.to_string(),
            child,
            stdin,
            pending,
            reader_handle: Some(reader_handle),
            tools: Vec::new(),
            last_error: None,
        };

        client.initialize()?;
        client.load_tools()?;
        Ok(client)
    }

    fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = REQUEST_ID.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = std::sync::mpsc::channel();

        {
            let mut map = self.pending.lock().map_err(|e| e.to_string())?;
            map.insert(id, tx);
        }

        let msg = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });

        self.send_message(&msg)?;

        match rx.recv_timeout(std::time::Duration::from_secs(30)) {
            Ok(resp) => {
                if let Some(err) = resp.get("error") {
                    return Err(err.to_string());
                }
                Ok(resp.get("result").cloned().unwrap_or(Value::Null))
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err(format!("MCP server exited during {}", method)),
            Err(_) => {
                if let Ok(mut pending) = self.pending.lock() {
                    pending.remove(&id);
                }
                Err(format!("MCP request timed out: {}", method))
            }
        }
    }

    fn send_message(&self, msg: &Value) -> Result<(), String> {
        let body = serde_json::to_string(msg).map_err(|e| e.to_string())?;
        let mut stdin = self.stdin.lock().map_err(|e| e.to_string())?;
        writeln!(stdin, "{}", body).map_err(|e| e.to_string())?;
        stdin.flush().map_err(|e| e.to_string())
    }

    fn initialize(&mut self) -> Result<(), String> {
        let result = self.request(
            "initialize",
            json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": { "name": "shape", "version": "0.1.0" }
            }),
        )?;
        if result.is_null() {
            return Err("MCP initialize returned null".to_string());
        }
        let _ = self.send_notification("notifications/initialized", json!({}))?;
        Ok(())
    }

    fn send_notification(&self, method: &str, params: Value) -> Result<(), String> {
        let msg = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        self.send_message(&msg)
    }

    fn load_tools(&mut self) -> Result<(), String> {
        let mut raw = Vec::new();
        let mut cursor: Option<String> = None;
        let mut seen = std::collections::HashSet::new();
        for _ in 0..32 {
            let params = match &cursor {
                Some(c) => json!({"cursor": c}),
                None => json!({}),
            };
            let result = self.request("tools/list", params)?;
            let (tools, next) = super::tools_list_page(&result);
            raw.extend(tools);
            match next {
                Some(next) if seen.insert(next.clone()) => cursor = Some(next),
                _ => break,
            }
        }
        let server_id = self.server_id.clone();
        let server_name = self.server_name.clone();
        self.tools = raw
            .iter()
            .filter_map(|tool| super::parse_mcp_tool(&server_id, &server_name, &server_name, tool))
            .collect();
        Ok(())
    }

    pub fn call_tool(&mut self, tool_name: &str, arguments: Value) -> Result<CallToolResult, String> {
        let result = self.request(
            "tools/call",
            json!({ "name": tool_name, "arguments": arguments }),
        )?;

        let is_error = result.get("isError").and_then(|v| v.as_bool()).unwrap_or(false);
        let content: Vec<ToolContent> = result
            .get("content")
            .and_then(|c| c.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let text = item.get("text")?.as_str()?.to_string();
                        Some(ToolContent::Text { text })
                    })
                    .collect()
            })
            .unwrap_or_default();

        Ok(CallToolResult { content, is_error })
    }
}

impl Drop for McpClient {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        // A launcher can leave its descendant holding stdout until stdin closes.
        if let Some(handle) = self.reader_handle.take().filter(|h| h.is_finished()) {
            let _ = handle.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_separate_mcp_messages_and_legacy_replies() {
        let mut input = &b"startup\n{\"id\":1}\n{\"id\":2}\r\nContent-Length: 8\r\n\r\n{\"id\":3}"[..];
        for id in 1..=3 {
            assert_eq!(read_message(&mut input).unwrap(), Some(json!({ "id": id })));
        }
        assert_eq!(read_message(&mut input).unwrap(), None);
    }
}

pub fn sanitize_name(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '_' })
        .collect::<String>()
        .trim_matches('_')
        .to_string()
}
