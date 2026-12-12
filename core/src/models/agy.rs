use super::*;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CommandSpec {
    pub program: String,
    pub args: Vec<String>,
}

fn base_name(token: &str) -> &str {
    token.rsplit(['/', '\\']).next().unwrap_or(token)
}

fn is_agy_token(token: &str) -> bool {
    let base = base_name(token);
    base.eq_ignore_ascii_case("agy") || base.eq_ignore_ascii_case("agy.exe")
}

fn is_wsl_token(token: &str) -> bool {
    let base = base_name(token);
    base.eq_ignore_ascii_case("wsl") || base.eq_ignore_ascii_case("wsl.exe")
}

fn strip_cli_scheme(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.len() >= 6 && trimmed[..6].eq_ignore_ascii_case("cli://") {
        trimmed[6..].trim()
    } else {
        trimmed
    }
}

pub(crate) fn is_cli_address(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.len() >= 6 && trimmed[..6].eq_ignore_ascii_case("cli://") {
        return !trimmed[6..].trim().is_empty();
    }
    if trimmed.len() >= 7 && trimmed[..7].eq_ignore_ascii_case("http://")
        || trimmed.len() >= 8 && trimmed[..8].eq_ignore_ascii_case("https://")
    {
        return false;
    }
    let mut tokens = trimmed.split_whitespace();
    let Some(first) = tokens.next() else {
        return false;
    };
    if is_agy_token(first) {
        return true;
    }
    is_wsl_token(first) && tokens.any(is_agy_token)
}

pub(crate) fn enabled(config: &ModelConfig) -> bool {
    is_cli_address(&config.url)
}

pub(crate) fn build_command_spec(
    raw_address: &str,
    model: &str,
    timeout_secs: u64,
) -> Result<CommandSpec> {
    let command_text = strip_cli_scheme(raw_address);
    let tokens: Vec<&str> = command_text.split_whitespace().collect();
    anyhow::ensure!(!tokens.is_empty(), "请填写 agy CLI 命令（例如 wsl agy 或 agy）");

    let mut agy_args = vec![
        "--output-format".to_owned(),
        "text".to_owned(),
        "--disable-slash-commands".to_owned(),
        "--print-timeout".to_owned(),
        format!("{}s", timeout_secs.max(1)),
    ];
    let trimmed_model = model.trim();
    if !trimmed_model.is_empty()
        && !trimmed_model.eq_ignore_ascii_case("auto")
        && !trimmed_model.eq_ignore_ascii_case("default")
    {
        agy_args.push("--model".to_owned());
        agy_args.push(trimmed_model.to_owned());
    }

    if is_wsl_token(tokens[0]) {
        let agy_pos = tokens
            .iter()
            .enumerate()
            .skip(1)
            .find_map(|(idx, tok)| is_agy_token(tok).then_some(idx))
            .context("WSL 命令中缺少 agy 可执行名（例如 wsl agy）")?;
        let wsl_flags = &tokens[1..agy_pos];
        let agy_bin = tokens[agy_pos];
        let extra_flags = &tokens[agy_pos + 1..];

        let mut args: Vec<String> = wsl_flags.iter().map(|s| (*s).to_owned()).collect();
        args.push("--exec".to_owned());
        args.push("/bin/bash".to_owned());
        args.push("-lc".to_owned());
        if agy_bin.eq_ignore_ascii_case("agy") {
            args.push("exec agy \"$@\"".to_owned());
            args.push("--".to_owned());
        } else {
            args.push("exec \"$0\" \"$@\"".to_owned());
            args.push(agy_bin.to_owned());
        }
        args.extend(extra_flags.iter().map(|s| (*s).to_owned()));
        args.extend(agy_args);
        Ok(CommandSpec {
            program: tokens[0].to_owned(),
            args,
        })
    } else {
        let mut args: Vec<String> = tokens[1..].iter().map(|s| (*s).to_owned()).collect();
        args.extend(agy_args);
        Ok(CommandSpec {
            program: tokens[0].to_owned(),
            args,
        })
    }
}

fn content_text(content: &Value) -> String {
    if let Some(text) = content.as_str() {
        return text.to_owned();
    }
    if let Some(parts) = content.as_array() {
        return parts
            .iter()
            .filter_map(|part| match part["type"].as_str() {
                Some("text" | "input_text" | "output_text") => part["text"].as_str(),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n");
    }
    String::new()
}

const NO_TOOLS_GUARD: &str = "\
[Execution Mode]
You are answering inside lucky(知否) in non-interactive text-only mode.
- NEVER call any local tools, shell commands, file-read/search tools, web tools, or MCP tools.
- Answer directly in plain text/Markdown using ONLY the conversation and retrieved SAG2 evidence provided below.
- Cite retrieved evidence using [1], [2] source_id markers. If evidence is insufficient, state what is missing without attempting local searches.";

pub(crate) fn prompt_from_payload(payload: &Value) -> Result<String> {
    let messages = payload["messages"]
        .as_array()
        .context("模型请求缺少 messages")?;
    if messages.len() == 1 && messages[0]["role"] == "user" {
        let text = content_text(&messages[0]["content"]);
        anyhow::ensure!(!text.trim().is_empty(), "模型请求内容为空");
        return Ok(text);
    }
    let mut sections = vec![NO_TOOLS_GUARD.to_owned()];
    for message in messages {
        let role = message["role"].as_str().unwrap_or("user");
        let text = content_text(&message["content"]);
        if text.trim().is_empty() {
            continue;
        }
        let header = match role {
            "system" => "[System]",
            "assistant" => "[Assistant]",
            "tool" => "[Tool]",
            _ => "[User]",
        };
        sections.push(format!("{header}\n{text}"));
    }
    anyhow::ensure!(sections.len() > 1, "模型请求内容为空");
    Ok(sections.join("\n\n"))
}

async fn run_prompt(
    config: &ModelConfig,
    prompt: &str,
    timeout: u64,
    cancel: &CancellationToken,
) -> Result<String> {
    let spec = build_command_spec(&config.url, &config.model, timeout)?;
    let mut command = tokio::process::Command::new(&spec.program);
    command
        .args(&spec.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000);
    }
    let mut child = command.spawn().map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            anyhow!("未找到 agy CLI 命令（{}），请确认已安装或配置为 wsl agy", spec.program)
        } else {
            anyhow!("无法启动 agy CLI（{}）：{err}", spec.program)
        }
    })?;

    let mut child_stdin = child.stdin.take();
    let prompt_bytes = prompt.as_bytes().to_vec();

    let output = tokio::select! {
        _ = cancel.cancelled() => return Err(cancelled()),
        res = tokio::time::timeout(Duration::from_secs(timeout.max(1)), async {
            if let Some(mut stdin) = child_stdin.take() {
                if let Err(err) = stdin.write_all(&prompt_bytes).await {
                    if err.kind() != std::io::ErrorKind::BrokenPipe {
                        return Err(anyhow!("向 agy CLI 写入提示词失败：{err}"));
                    }
                }
                if let Err(err) = stdin.shutdown().await {
                    if err.kind() != std::io::ErrorKind::BrokenPipe {
                        return Err(anyhow!("关闭 agy CLI 标准输入失败：{err}"));
                    }
                }
            }
            child
                .wait_with_output()
                .await
                .map_err(|err| anyhow!("等待 agy CLI 执行结果失败：{err}"))
        }) => {
            match res {
                Ok(Ok(output)) => output,
                Ok(Err(err)) => return Err(err),
                Err(_) => bail!("agy CLI 执行超时（{} 秒）", timeout.max(1)),
            }
        }
    };

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    if !output.status.success() {
        let code = output.status.code();
        let detail = if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            "无错误输出".to_owned()
        };
        if code == Some(127) || detail.to_ascii_lowercase().contains("command not found") {
            bail!("未找到 agy CLI 命令（退出码 127）：{detail}");
        }
        match code {
            Some(code) => bail!("agy CLI 执行失败（退出码 {code}）：{detail}"),
            None => bail!("agy CLI 被信号中断：{detail}"),
        }
    }
    anyhow::ensure!(!stdout.is_empty(), "agy CLI 未返回回答内容");
    Ok(stdout)
}

pub(super) async fn turn(
    config: &ModelConfig,
    payload: &Value,
    timeout: u64,
    cancel: &CancellationToken,
    mut emit: impl FnMut(ChatDelta<'_>),
) -> Result<ChatTurn> {
    let prompt = prompt_from_payload(payload)?;
    let text = run_prompt(config, &prompt, timeout, cancel).await?;
    emit(ChatDelta::Content(&text));
    Ok(ChatTurn {
        tool_calls: vec![],
        text,
        input_tokens: None,
        output_tokens: None,
        response_output: vec![],
    })
}

pub(super) async fn test_connection(config: &ModelConfig, timeout: u64) -> Result<String> {
    let cancel = CancellationToken::new();
    let reply = run_prompt(config, "Reply with OK.", timeout, &cancel).await?;
    anyhow::ensure!(!reply.trim().is_empty(), "agy CLI 已连通，但未返回回答");
    Ok("连接成功".into())
}

pub(crate) fn build_models_command_spec(raw_address: &str) -> Result<CommandSpec> {
    let command_text = strip_cli_scheme(raw_address);
    let tokens: Vec<&str> = command_text.split_whitespace().collect();
    anyhow::ensure!(!tokens.is_empty(), "请填写 agy CLI 命令（例如 wsl agy 或 agy）");

    if is_wsl_token(tokens[0]) {
        let agy_pos = tokens
            .iter()
            .enumerate()
            .skip(1)
            .find_map(|(idx, tok)| is_agy_token(tok).then_some(idx))
            .context("WSL 命令中缺少 agy 可执行名（例如 wsl agy）")?;
        let wsl_flags = &tokens[1..agy_pos];
        let agy_bin = tokens[agy_pos];

        let mut args: Vec<String> = wsl_flags.iter().map(|s| (*s).to_owned()).collect();
        args.push("--exec".to_owned());
        args.push("/bin/bash".to_owned());
        args.push("-lc".to_owned());
        if agy_bin.eq_ignore_ascii_case("agy") {
            args.push("exec agy \"$@\"".to_owned());
            args.push("--".to_owned());
        } else {
            args.push("exec \"$0\" \"$@\"".to_owned());
            args.push(agy_bin.to_owned());
        }
        args.push("models".to_owned());
        Ok(CommandSpec {
            program: tokens[0].to_owned(),
            args,
        })
    } else {
        Ok(CommandSpec {
            program: tokens[0].to_owned(),
            args: vec!["models".to_owned()],
        })
    }
}

pub(crate) fn parse_models_output(stdout: &str) -> Vec<String> {
    let mut models = vec!["auto".to_owned()];
    let mut seen = std::collections::HashSet::new();
    seen.insert("auto".to_owned());

    for raw_line in stdout.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let candidate = if let Some((id, _label)) = line.split_once('\t') {
            id.trim()
        } else if !line.contains(char::is_whitespace) {
            line
        } else {
            let id = line.split_whitespace().next().unwrap_or_default();
            if id.bytes().any(|byte| matches!(byte, b'-' | b'_' | b'.' | b'/')) {
                id
            } else {
                continue;
            }
        };
        if candidate.is_empty()
            || !candidate
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':' | b'/'))
        {
            continue;
        }
        if seen.insert(candidate.to_owned()) {
            models.push(candidate.to_owned());
        }
    }
    models
}

pub(super) async fn list_models(raw_address: &str, timeout: u64) -> Result<Vec<String>> {
    let spec = build_models_command_spec(raw_address)?;
    let mut command = tokio::process::Command::new(&spec.program);
    command
        .args(&spec.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000);
    }
    let child = command.spawn().map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            anyhow!("未找到 agy CLI 命令（{}），请确认已安装或配置为 wsl agy", spec.program)
        } else {
            anyhow!("启动 agy CLI 获取模型列表失败：{err}")
        }
    })?;

    let timeout_secs = timeout.max(15);
    let output = match tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(err)) => bail!("等待 agy CLI 获取模型列表失败：{err}"),
        Err(_) => bail!("获取 agy CLI 模型列表超时（{timeout_secs} 秒）"),
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    if !output.status.success() {
        let detail = if !stderr.is_empty() {
            stderr
        } else if !stdout.trim().is_empty() {
            stdout.trim().to_owned()
        } else {
            "无错误输出".to_owned()
        };
        match output.status.code() {
            Some(code) => bail!("获取 agy CLI 模型列表失败（退出码 {code}）：{detail}"),
            None => bail!("获取 agy CLI 模型列表被中断：{detail}"),
        }
    }
    Ok(parse_models_output(&stdout))
}

pub(crate) fn build_usage_command_spec(raw_address: &str) -> Result<CommandSpec> {
    let command_text = strip_cli_scheme(raw_address);
    let tokens: Vec<&str> = command_text.split_whitespace().collect();
    anyhow::ensure!(!tokens.is_empty(), "请填写 agy CLI 命令（例如 wsl agy 或 agy）");

    if is_wsl_token(tokens[0]) {
        let agy_pos = tokens
            .iter()
            .enumerate()
            .skip(1)
            .find_map(|(idx, tok)| is_agy_token(tok).then_some(idx))
            .context("WSL 命令中缺少 agy 可执行名（例如 wsl agy）")?;
        let wsl_flags = &tokens[1..agy_pos];
        let agy_bin = tokens[agy_pos];

        let mut args: Vec<String> = wsl_flags.iter().map(|s| (*s).to_owned()).collect();
        args.push("--exec".to_owned());
        args.push("/bin/bash".to_owned());
        args.push("-lc".to_owned());
        if agy_bin.eq_ignore_ascii_case("agy") {
            args.push("exec agy \"$@\"".to_owned());
            args.push("--".to_owned());
        } else {
            args.push("exec \"$0\" \"$@\"".to_owned());
            args.push(agy_bin.to_owned());
        }
        args.push("usage".to_owned());
        args.push("--json".to_owned());
        Ok(CommandSpec {
            program: tokens[0].to_owned(),
            args,
        })
    } else {
        Ok(CommandSpec {
            program: tokens[0].to_owned(),
            args: vec!["usage".to_owned(), "--json".to_owned()],
        })
    }
}

pub(crate) fn parse_usage_output(stdout: &str) -> Result<sag_protocol::AgyUsage> {
    let trimmed = stdout.trim();
    anyhow::ensure!(!trimmed.is_empty(), "agy usage 未返回任何输出");
    let value: Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(_) => {
            let start = trimmed.find('{').context("agy usage 输出不是有效的 JSON")?;
            let end = trimmed.rfind('}').context("agy usage 输出不是有效的 JSON")?;
            anyhow::ensure!(end >= start, "agy usage 输出不是有效的 JSON");
            serde_json::from_str(&trimmed[start..=end]).context("解析 agy usage JSON 失败")?
        }
    };
    if let Some(status) = value.get("status").and_then(Value::as_str) {
        anyhow::ensure!(
            status.eq_ignore_ascii_case("SUCCESS"),
            "agy usage 返回非成功状态：{status}"
        );
    }
    let data = value
        .pointer("/command/data")
        .or_else(|| value.get("data"))
        .unwrap_or(&value);
    serde_json::from_value(data.clone()).context("解析 agy usage 数据结构失败")
}

pub async fn fetch_usage(config: &ModelConfig) -> Result<sag_protocol::AgyUsage> {
    anyhow::ensure!(is_cli_address(&config.url), "当前模型地址不是 agy CLI");
    let spec = build_usage_command_spec(&config.url)?;
    let mut command = tokio::process::Command::new(&spec.program);
    command
        .args(&spec.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000);
    }
    let child = command.spawn().map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            anyhow!("未找到 agy CLI 命令（{}），请确认已安装或配置为 wsl agy", spec.program)
        } else {
            anyhow!("启动 agy CLI 获取额度失败：{err}")
        }
    })?;

    let timeout_secs = 15;
    let output = match tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(err)) => bail!("等待 agy CLI 获取额度失败：{err}"),
        Err(_) => bail!("获取 agy CLI 额度超时（{timeout_secs} 秒）"),
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    if !output.status.success() {
        let detail = if !stderr.is_empty() {
            stderr
        } else if !stdout.trim().is_empty() {
            stdout.trim().to_owned()
        } else {
            "无错误输出".to_owned()
        };
        match output.status.code() {
            Some(code) => bail!("获取 agy CLI 额度失败（退出码 {code}）：{detail}"),
            None => bail!("获取 agy CLI 额度被中断：{detail}"),
        }
    }
    parse_usage_output(&stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_agy_and_wsl_cli_addresses() {
        assert!(is_cli_address("wsl agy"));
        assert!(is_cli_address("wsl -d Ubuntu-24.04 agy"));
        assert!(is_cli_address("wsl.exe agy"));
        assert!(is_cli_address("agy"));
        assert!(is_cli_address("/home/user/.local/bin/agy"));
        assert!(is_cli_address("cli://wsl agy"));
        assert!(!is_cli_address("https://api.openai.com/v1"));
        assert!(!is_cli_address("http://127.0.0.1:8000/v1"));
        assert!(!is_cli_address("wsl ls"));
        assert!(!is_cli_address(""));
    }

    #[test]
    fn builds_safe_wsl_login_shell_command_without_shell_interpolation() {
        let spec = build_command_spec("wsl -d Ubuntu-24.04 agy", "gemini-2.5-pro", 45).unwrap();
        assert_eq!(spec.program, "wsl");
        assert_eq!(
            spec.args,
            vec![
                "-d",
                "Ubuntu-24.04",
                "--exec",
                "/bin/bash",
                "-lc",
                "exec agy \"$@\"",
                "--",
                "--output-format",
                "text",
                "--disable-slash-commands",
                "--print-timeout",
                "45s",
                "--model",
                "gemini-2.5-pro",
            ]
        );
    }

    #[test]
    fn omits_model_flag_for_auto_or_default_and_supports_direct_agy() {
        let spec = build_command_spec("agy", "auto", 30).unwrap();
        assert_eq!(spec.program, "agy");
        assert_eq!(
            spec.args,
            vec![
                "--output-format",
                "text",
                "--disable-slash-commands",
                "--print-timeout",
                "30s",
            ]
        );
    }

    #[test]
    fn extracts_prompt_from_messages_payload() {
        let single = json!({"messages":[{"role":"user","content":"Reply with OK."}]});
        assert_eq!(prompt_from_payload(&single).unwrap(), "Reply with OK.");

        let multi = json!({
            "messages":[
                {"role":"system","content":"Be concise."},
                {"role":"user","content":[{"type":"text","text":"Hello"}]}
            ]
        });
        let rendered = prompt_from_payload(&multi).unwrap();
        assert!(rendered.starts_with("[Execution Mode]"));
        assert!(rendered.contains("NEVER call any local tools"));
        assert!(rendered.ends_with("[System]\nBe concise.\n\n[User]\nHello"));
    }

    #[test]
    fn builds_safe_models_command_spec_for_wsl_and_direct_agy() {
        let wsl_spec = build_models_command_spec("wsl -d Ubuntu-24.04 agy").unwrap();
        assert_eq!(wsl_spec.program, "wsl");
        assert_eq!(
            wsl_spec.args,
            vec!["-d", "Ubuntu-24.04", "--exec", "/bin/bash", "-lc", "exec agy \"$@\"", "--", "models"]
        );

        let direct_spec = build_models_command_spec("agy").unwrap();
        assert_eq!(direct_spec.program, "agy");
        assert_eq!(direct_spec.args, vec!["models"]);
    }

    #[test]
    fn parses_agy_models_output_and_skips_status_lines() {
        let sample = "\
Fetching available models...
gemini-4-neon-high\tGemini 4 Neon (High)
gemini-4-neon-medium\tGemini 4 Neon (Medium)
gemini-4-neon-high\tGemini 4 Neon (High)
claude-opus-5-5-high\tClaude Opus 5.5 (High)
claude-sonnet-5-5-high    Claude Sonnet 5.5 (High)
";
        assert_eq!(
            parse_models_output(sample),
            vec!["auto", "gemini-4-neon-high", "gemini-4-neon-medium", "claude-opus-5-5-high", "claude-sonnet-5-5-high"]
        );
    }

    #[test]
    fn build_usage_command_spec_handles_wsl_and_native() {
        let wsl_spec = build_usage_command_spec("wsl -d Ubuntu-24.04 agy").unwrap();
        assert_eq!(wsl_spec.program, "wsl");
        assert_eq!(
            wsl_spec.args,
            vec!["-d", "Ubuntu-24.04", "--exec", "/bin/bash", "-lc", "exec agy \"$@\"", "--", "usage", "--json"]
        );

        let direct_spec = build_usage_command_spec("agy").unwrap();
        assert_eq!(direct_spec.program, "agy");
        assert_eq!(direct_spec.args, vec!["usage", "--json"]);
    }

    #[test]
    fn parse_usage_output_parses_groups_and_buckets() {
        let sample = r#"{
            "status": "SUCCESS",
            "command": {
                "name": "usage",
                "data": {
                    "description": "Current usage quotas",
                    "groups": [
                        {
                            "name": "Gemini Models",
                            "description": "Shared across Gemini",
                            "buckets": [
                                {
                                    "id": "gemini-weekly",
                                    "name": "Weekly Limit Remaining",
                                    "description": "Weekly quota",
                                    "window": "weekly",
                                    "remaining_fraction": 0.25727,
                                    "reset_time": "2026-12-13T00:43:24Z"
                                }
                            ]
                        }
                    ]
                }
            }
        }"#;
        let parsed = parse_usage_output(sample).unwrap();
        assert_eq!(parsed.description, "Current usage quotas");
        assert_eq!(parsed.groups.len(), 1);
        assert_eq!(parsed.groups[0].name, "Gemini Models");
        assert_eq!(parsed.groups[0].buckets.len(), 1);
        let bucket = &parsed.groups[0].buckets[0];
        assert_eq!(bucket.id, "gemini-weekly");
        assert_eq!(bucket.window, "weekly");
        assert!((bucket.remaining_fraction - 0.25727).abs() < 1e-6);
        assert_eq!(bucket.reset_time, "2026-12-13T00:43:24Z");
    }

    #[test]
    fn deepseek_key_persists_across_agy_cli_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let deepseek = ModelConfig {
            url: "https://api.deepseek.com".into(),
            model: "deepseek-chat".into(),
            models: vec!["deepseek-chat".into()],
            ..Default::default()
        };
        let agy_wsl = ModelConfig {
            url: "wsl agy".into(),
            model: "auto".into(),
            models: vec!["auto".into()],
            ..Default::default()
        };
        let agy_cli = ModelConfig {
            url: "cli://wsl agy".into(),
            model: "auto".into(),
            models: vec!["auto".into()],
            ..Default::default()
        };

        assert_eq!(answer_secret_kind(&deepseek), "answer:deepseek");
        assert_eq!(answer_secret_kind(&agy_wsl), "answer:agy");
        assert_eq!(answer_secret_kind(&agy_cli), "answer:agy");

        save_provider_secret(dir.path(), &deepseek, "sk-deepseek-roundtrip").unwrap();
        save_provider_secret(dir.path(), &agy_wsl, "").unwrap();
        save_provider_secret(dir.path(), &agy_cli, "").unwrap();

        assert!(has_secret(dir.path(), "answer:deepseek").unwrap());
        assert_eq!(provider_secret(dir.path(), &deepseek).unwrap(), "sk-deepseek-roundtrip");
        assert_eq!(saved_answer_providers(dir.path()).unwrap(), vec!["answer:deepseek".to_string()]);
    }
}
