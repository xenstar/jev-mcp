// Minimal std-only MCP stdio probe used to measure the startup/RSS floor of a
// native Rust implementation. It does NOT implement tools or providers; it
// completes initialize + tools/list so the MCP client can connect.
//
// Build: rustc -O bench/prototypes/rust-mcp-probe.rs -o bench/prototypes/rust-mcp-probe.exe

use std::io::{self, BufRead, Write};

fn find_after<'a>(line: &'a str, needle: &str) -> Option<&'a str> {
    line.find(needle).map(|i| &line[i + needle.len()..])
}

fn json_string_value(line: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\":", key);
    let rest = find_after(line, &needle)?.trim_start();
    if !rest.starts_with('"') {
        return None;
    }
    let mut out = String::new();
    let mut escaped = false;
    for ch in rest[1..].chars() {
        if escaped {
            out.push(ch);
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == '"' {
            return Some(out);
        } else {
            out.push(ch);
        }
    }
    None
}

fn json_id_value(line: &str) -> String {
    let needle = "\"id\":";
    let rest = match find_after(line, needle) {
        Some(v) => v.trim_start(),
        None => return "null".to_string(),
    };
    if rest.starts_with('"') {
        let mut out = String::from("\"");
        let mut escaped = false;
        for ch in rest[1..].chars() {
            if escaped {
                out.push(ch);
                escaped = false;
            } else if ch == '\\' {
                out.push(ch);
                escaped = true;
            } else if ch == '"' {
                out.push('"');
                return out;
            } else {
                out.push(ch);
            }
        }
        return out;
    }
    let end = rest
        .find(|c: char| !(c.is_ascii_digit() || c == '-'))
        .unwrap_or(rest.len());
    rest[..end].to_string()
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let tools = [
        "secondjudge_verify", "secondjudge_screen", "secondjudge_probability",
        "secondjudge_find", "secondjudge_classify", "secondjudge_decide",
        "secondjudge_rerank", "secondjudge_compare", "secondjudge_extract",
        "secondjudge_audit", "secondjudge_review", "secondjudge_gate",
    ];
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(v) => v,
            Err(_) => break,
        };
        let method = match json_string_value(&line, "method") {
            Some(v) => v,
            None => continue,
        };
        if !line.contains("\"id\":") {
            continue; // notification
        }
        let id = json_id_value(&line);
        match method.as_str() {
            "initialize" => {
                let version = json_string_value(&line, "protocolVersion").unwrap_or_else(|| "2025-06-18".to_string());
                let body = format!(
                    "{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{\"protocolVersion\":\"{}\",\"capabilities\":{{\"tools\":{{\"listChanged\":false}}}},\"serverInfo\":{{\"name\":\"rust-mcp-probe\",\"version\":\"0.1.0\"}}}}}}",
                    id, version
                );
                let _ = writeln!(out, "{}", body);
            }
            "tools/list" => {
                let list: Vec<String> = tools.iter().map(|name| {
                    format!("{{\"name\":\"{}\",\"inputSchema\":{{\"type\":\"object\",\"properties\":{{}}}}}}", name)
                }).collect();
                let body = format!("{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{\"tools\":[{}]}}}}", id, list.join(","));
                let _ = writeln!(out, "{}", body);
            }
            "ping" => {
                let _ = writeln!(out, "{{\"jsonrpc\":\"2.0\",\"id\":{},\"result\":{{}}}}", id);
            }
            _ => {
                let _ = writeln!(out, "{{\"jsonrpc\":\"2.0\",\"id\":{},\"error\":{{\"code\":-32601,\"message\":\"Method not found\"}}}}", id);
            }
        }
        let _ = out.flush();
    }
}
