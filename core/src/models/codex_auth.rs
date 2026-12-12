use super::*;
use base64::Engine as _;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const DEFAULT_CODEX_RESPONSES_URL: &str = "https://chatgpt.com/backend-api/codex/responses";
const DEFAULT_REFRESH_URL: &str = "https://auth.openai.com/oauth/token";
const CODEX_CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
const DEFAULT_INSTRUCTIONS: &str = "You are a helpful assistant.";
const CACHE_TTL: Duration = Duration::from_secs(5);
const REFRESH_MARGIN_SECS: i64 = 300;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum AuthSource {
    File(PathBuf),
    Wsl,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LocalOpenAiAuth {
    ChatGptOAuth {
        access_token: String,
        refresh_token: Option<String>,
        account_id: Option<String>,
        source: AuthSource,
    },
    ApiKey(String),
}

static AUTH_CACHE: Mutex<Option<(Instant, Option<LocalOpenAiAuth>)>> = Mutex::new(None);
static REFRESH_LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();

pub(crate) fn is_openai_endpoint(config: &ModelConfig) -> bool {
    is_openai_url(&config.url)
}

pub(crate) fn is_openai_url(raw: &str) -> bool {
    reqwest::Url::parse(raw.trim())
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .is_some_and(|host| host == "api.openai.com" || host == "chatgpt.com")
}

fn decode_jwt_payload(token: &str) -> Option<Value> {
    let payload = token.split('.').nth(1)?;
    let trimmed = payload.trim_end_matches('=');
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(trimmed)
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn jwt_account_id(token: &str) -> Option<String> {
    let claims = decode_jwt_payload(token)?;
    claims
        .get("https://api.openai.com/auth")
        .and_then(|auth| auth.get("chatgpt_account_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn jwt_is_expiring_soon(token: &str, margin_secs: i64) -> bool {
    decode_jwt_payload(token)
        .and_then(|claims| claims.get("exp").and_then(Value::as_i64))
        .is_some_and(|exp| chrono::Utc::now().timestamp() + margin_secs >= exp)
}

pub(crate) fn parse_auth_json(raw: &str, source: AuthSource) -> Option<LocalOpenAiAuth> {
    let value: Value = serde_json::from_str(raw).ok()?;
    if let Some(tokens) = value.get("tokens").and_then(Value::as_object) {
        if let Some(access_token) = tokens
            .get("access_token")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let refresh_token = tokens
                .get("refresh_token")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let account_id = tokens
                .get("account_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .or_else(|| jwt_account_id(access_token));
            return Some(LocalOpenAiAuth::ChatGptOAuth {
                access_token: access_token.to_owned(),
                refresh_token,
                account_id,
                source,
            });
        }
    }
    if let Some(api_key) = value
        .get("OPENAI_API_KEY")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(LocalOpenAiAuth::ApiKey(api_key.to_owned()));
    }
    None
}

fn load_from_path(path: PathBuf) -> Option<LocalOpenAiAuth> {
    let raw = std::fs::read_to_string(&path).ok()?;
    parse_auth_json(&raw, AuthSource::File(path))
}

#[cfg(windows)]
fn load_from_wsl() -> Option<LocalOpenAiAuth> {
    use std::os::windows::process::CommandExt;
    let output = std::process::Command::new("wsl")
        .args([
            "--exec",
            "/bin/sh",
            "-c",
            "cat \"${CODEX_HOME:-$HOME/.codex}/auth.json\" 2>/dev/null",
        ])
        .creation_flags(0x0800_0000)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8(output.stdout).ok()?;
    parse_auth_json(&raw, AuthSource::Wsl)
}

#[cfg(not(windows))]
fn load_from_wsl() -> Option<LocalOpenAiAuth> {
    None
}

fn load_uncached() -> Option<LocalOpenAiAuth> {
    if let Some(codex_home) = std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()) {
        return load_from_path(PathBuf::from(codex_home).join("auth.json"));
    }
    if let Some(home) = dirs::home_dir() {
        if let Some(auth) = load_from_path(home.join(".codex").join("auth.json")) {
            return Some(auth);
        }
    }
    load_from_wsl()
}

pub(crate) fn load() -> Option<LocalOpenAiAuth> {
    if std::env::var_os("CODEX_HOME").is_some_and(|v| !v.is_empty()) {
        return load_uncached();
    }
    if let Ok(guard) = AUTH_CACHE.lock() {
        if let Some((fetched_at, cached)) = guard.as_ref() {
            if fetched_at.elapsed() < CACHE_TTL {
                return cached.clone();
            }
        }
    }
    let loaded = load_uncached();
    if let Ok(mut guard) = AUTH_CACHE.lock() {
        *guard = Some((Instant::now(), loaded.clone()));
    }
    loaded
}

pub(crate) fn available() -> bool {
    load().is_some()
}

pub(crate) fn invalidate_cache() {
    if let Ok(mut guard) = AUTH_CACHE.lock() {
        *guard = None;
    }
}

pub(crate) fn should_use_oauth(config: &ModelConfig, supplied_key: &str) -> bool {
    supplied_key.trim().is_empty()
        && is_openai_endpoint(config)
        && matches!(load(), Some(LocalOpenAiAuth::ChatGptOAuth { .. }))
}

pub(crate) fn should_use_oauth_for_url(raw_url: &str, supplied_key: &str) -> bool {
    supplied_key.trim().is_empty()
        && is_openai_url(raw_url)
        && matches!(load(), Some(LocalOpenAiAuth::ChatGptOAuth { .. }))
}

pub(crate) fn codex_responses_url() -> String {
    if let Ok(base) = std::env::var("CODEX_API_BASE_URL") {
        let trimmed = base.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            if trimmed.ends_with("/responses") {
                return trimmed.to_owned();
            }
            return format!("{trimmed}/responses");
        }
    }
    DEFAULT_CODEX_RESPONSES_URL.to_owned()
}

fn refresh_token_url() -> String {
    std::env::var("CODEX_REFRESH_TOKEN_URL_OVERRIDE")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_REFRESH_URL.to_owned())
}

fn persist_refreshed_tokens(
    source: &AuthSource,
    access_token: &str,
    refresh_token: Option<&str>,
    id_token: Option<&str>,
    account_id: Option<&str>,
) {
    let AuthSource::File(path) = source else {
        return;
    };
    let Ok(existing) = std::fs::read_to_string(path) else {
        return;
    };
    let Ok(mut root) = serde_json::from_str::<Value>(&existing) else {
        return;
    };
    let Some(tokens) = root.get_mut("tokens").and_then(Value::as_object_mut) else {
        return;
    };
    tokens.insert("access_token".into(), json!(access_token));
    if let Some(rt) = refresh_token.filter(|s| !s.is_empty()) {
        tokens.insert("refresh_token".into(), json!(rt));
    }
    if let Some(id) = id_token.filter(|s| !s.is_empty()) {
        tokens.insert("id_token".into(), json!(id));
    }
    if let Some(acct) = account_id.filter(|s| !s.is_empty()) {
        tokens.insert("account_id".into(), json!(acct));
    }
    if let Some(obj) = root.as_object_mut() {
        obj.insert(
            "last_refresh".into(),
            json!(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)),
        );
    }
    let Some(dir) = path.parent() else {
        return;
    };
    if let Ok(mut tmp) = tempfile::NamedTempFile::new_in(dir) {
        use std::io::Write;
        if let Ok(bytes) = serde_json::to_vec_pretty(&root) {
            if tmp.write_all(&bytes).is_ok() && tmp.as_file().sync_all().is_ok() {
                let _ = tmp.persist(path);
            }
        }
    }
}

async fn refresh_oauth(
    client: &Client,
    refresh_token: &str,
    fallback_account_id: Option<String>,
    source: &AuthSource,
    timeout: u64,
    cancel: &CancellationToken,
) -> Result<(String, Option<String>)> {
    let lock = REFRESH_LOCK.get_or_init(|| tokio::sync::Mutex::new(()));
    let _guard = lock.lock().await;

    let body = json!({
        "grant_type": "refresh_token",
        "refresh_token": refresh_token,
        "client_id": CODEX_CLIENT_ID,
    });
    let req = client
        .post(refresh_token_url())
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(timeout.clamp(5, 30)))
        .json(&body);
    let response = tokio::select! {
        _ = cancel.cancelled() => return Err(cancelled()),
        res = req.send() => res.map_err(|e| anyhow!(e.without_url()).context("刷新本机 OpenAI 登录态失败"))?,
    };
    if !response.status().is_success() {
        let status = response.status().as_u16();
        bail!("刷新本机 OpenAI 登录态失败（HTTP {status}），请在终端重新执行 codex login");
    }
    let value: Value = tokio::select! {
        _ = cancel.cancelled() => return Err(cancelled()),
        res = response.json() => res.context("刷新本机 OpenAI 登录态响应格式无效")?,
    };
    let access_token = value["access_token"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .context("刷新本机 OpenAI 登录态未返回 access_token")?
        .to_owned();
    let new_refresh = value["refresh_token"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let new_id = value["id_token"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let account_id = jwt_account_id(&access_token).or(fallback_account_id);
    persist_refreshed_tokens(
        source,
        &access_token,
        new_refresh.as_deref(),
        new_id,
        account_id.as_deref(),
    );
    invalidate_cache();
    Ok((access_token, account_id))
}

pub(crate) fn codex_request_payload(payload: &Value) -> Value {
    let mut instructions_parts = vec![];
    let mut input = vec![];
    for message in payload["messages"].as_array().into_iter().flatten() {
        let role = message["role"].as_str().unwrap_or("user");
        if matches!(role, "system" | "developer") {
            let text = match &message["content"] {
                Value::String(s) => s.clone(),
                Value::Array(parts) => parts
                    .iter()
                    .filter_map(|part| match part["type"].as_str() {
                        Some("text" | "input_text" | "output_text") => part["text"].as_str(),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n"),
                _ => String::new(),
            };
            if !text.trim().is_empty() {
                instructions_parts.push(text);
            }
            continue;
        }
        if let Some(output) = message["responses_output"].as_array() {
            input.extend(output.iter().cloned());
        } else if role == "tool" {
            input.push(json!({
                "type": "function_call_output",
                "call_id": message["tool_call_id"],
                "output": message["content"],
            }));
        } else {
            if !message["content"].is_null() {
                input.push(json!({
                    "role": role,
                    "content": responses::response_content(&message["content"]),
                }));
            }
            if let Some(calls) = message["tool_calls"].as_array() {
                for call in calls {
                    input.push(json!({
                        "type": "function_call",
                        "call_id": call["id"],
                        "name": call["function"]["name"],
                        "arguments": call["function"]["arguments"],
                    }));
                }
            }
        }
    }
    let instructions = if instructions_parts.is_empty() {
        DEFAULT_INSTRUCTIONS.to_owned()
    } else {
        instructions_parts.join("\n\n")
    };
    let mut request = json!({
        "model": payload["model"],
        "instructions": instructions,
        "input": input,
        "stream": true,
        "store": false,
        "include": ["reasoning.encrypted_content"],
    });
    if let Some(effort) = payload.get("reasoning_effort") {
        request["reasoning"] = json!({"effort": effort, "summary": "auto"});
    }
    if let Some(tools) = payload["tools"].as_array() {
        request["tools"] = json!(tools
            .iter()
            .map(|tool| {
                let mut definition = tool["function"].clone();
                definition["type"] = json!("function");
                if definition.get("strict").is_none() {
                    definition["strict"] = json!(false);
                }
                definition
            })
            .collect::<Vec<_>>());
    }
    if let Some(format) = payload.get("response_format") {
        request["text"] = json!({"format": format});
    }
    for field in ["tool_choice", "parallel_tool_calls"] {
        if let Some(value) = payload.get(field) {
            request[field] = value.clone();
        }
    }
    request
}

async fn send_codex_request(
    client: &Client,
    url: &str,
    access_token: &str,
    account_id: Option<&str>,
    body: &Value,
    timeout: u64,
    runtime: &RuntimeSettings,
    cancel: &CancellationToken,
) -> Result<reqwest::Response> {
    let mut attempt = 0;
    let mut failures = 0;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(runtime.retry_total_secs);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            bail!("模型请求超过总时间限制")
        }
        let mut req = client
            .post(url)
            .timeout(Duration::from_secs(timeout).min(remaining))
            .bearer_auth(access_token)
            .header("OpenAI-Beta", "responses=experimental")
            .header("originator", "codex_cli_rs")
            .header("Accept", "text/event-stream")
            .json(body);
        if let Some(acct) = account_id.filter(|s| !s.is_empty()) {
            req = req.header("ChatGPT-Account-ID", acct);
        }
        let response = tokio::select! {
            _ = cancel.cancelled() => return Err(cancelled()),
            res = req.send() => res,
        };
        match response {
            Ok(response) => {
                if response.status().is_success() {
                    return Ok(response);
                }
                let status = response.status();
                let retry = matches!(
                    status.as_u16(),
                    408 | 429 | 499 | 500 | 502 | 503 | 504 | 529
                );
                let body_bytes = tokio::select! {
                    _ = cancel.cancelled() => return Err(cancelled()),
                    res = response.bytes() => res?,
                };
                let text = if body_bytes.starts_with(&[0x1f, 0x8b]) {
                    use std::io::Read;
                    let mut decoded = String::new();
                    flate2::read::GzDecoder::new(body_bytes.as_ref())
                        .read_to_string(&mut decoded)
                        .context("模型错误响应解压失败")?;
                    decoded
                } else {
                    String::from_utf8_lossy(&body_bytes).into_owned()
                };
                let detail = redact(&text.chars().take(500).collect::<String>(), access_token);
                if !retry || failures >= runtime.retry_count {
                    return Err(RequestError {
                        status: status.as_u16(),
                        detail,
                    }
                    .into());
                }
                failures += 1;
            }
            Err(e) => {
                if failures >= runtime.retry_count
                    || !(e.is_timeout() || e.is_connect() || e.is_request())
                {
                    return Err(anyhow!(e.without_url()).context("模型连接失败"));
                }
                failures += 1;
            }
        }
        let delay = runtime
            .retry_base_secs
            .saturating_mul(1u64 << attempt.min(10))
            .min(runtime.retry_max_secs);
        attempt += 1;
        tokio::select! {
            _ = cancel.cancelled() => return Err(cancelled()),
            _ = tokio::time::sleep_until(deadline) => bail!("模型请求超过总时间限制"),
            _ = tokio::time::sleep(Duration::from_secs(delay)) => {}
        }
    }
}

pub(super) async fn turn(
    client: &Client,
    payload: &Value,
    timeout: u64,
    runtime: &RuntimeSettings,
    cancel: &CancellationToken,
    mut emit: impl FnMut(ChatDelta<'_>),
    require_complete: bool,
) -> Result<ChatTurn> {
    let Some(LocalOpenAiAuth::ChatGptOAuth {
        mut access_token,
        refresh_token,
        mut account_id,
        source,
    }) = load()
    else {
        bail!("未检测到本机 Codex OpenAI 登录态（~/.codex/auth.json），请先执行 codex login 或填写 API 密钥");
    };

    if jwt_is_expiring_soon(&access_token, REFRESH_MARGIN_SECS) {
        if let Some(rt) = refresh_token.as_deref() {
            if let Ok((new_token, new_account)) =
                refresh_oauth(client, rt, account_id.clone(), &source, timeout, cancel).await
            {
                access_token = new_token;
                account_id = new_account;
            }
        }
    }

    let url = codex_responses_url();
    let request_body = codex_request_payload(payload);
    let response = match send_codex_request(
        client,
        &url,
        &access_token,
        account_id.as_deref(),
        &request_body,
        timeout,
        runtime,
        cancel,
    )
    .await
    {
        Ok(resp) => resp,
        Err(err)
            if err
                .downcast_ref::<RequestError>()
                .is_some_and(|e| e.status == 401)
                && refresh_token.is_some() =>
        {
            let rt = refresh_token.as_deref().unwrap();
            let (new_token, new_account) =
                refresh_oauth(client, rt, account_id.clone(), &source, timeout, cancel).await?;
            access_token = new_token;
            account_id = new_account;
            send_codex_request(
                client,
                &url,
                &access_token,
                account_id.as_deref(),
                &request_body,
                timeout,
                runtime,
                cancel,
            )
            .await?
        }
        Err(err) => return Err(err),
    };

    responses::parse_stream(response, &access_token, cancel, &mut emit, require_complete).await
}

pub(crate) fn list_models() -> Vec<String> {
    [
        "gpt-5.4",
        "gpt-5.3-codex",
        "gpt-5.2-codex",
        "gpt-5.1-codex",
        "gpt-5-codex",
        "gpt-5",
        "gpt-5-mini",
        "o3",
        "o4-mini",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    static ENV_LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();

    fn make_jwt(claims: Value) -> String {
        let header = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(br#"{"alg":"RS256","typ":"JWT"}"#);
        let body = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(serde_json::to_vec(&claims).unwrap());
        format!("{header}.{body}.sig")
    }

    #[test]
    fn parses_codex_oauth_and_extracts_account_id_from_jwt() {
        let token = make_jwt(json!({
            "exp": chrono::Utc::now().timestamp() + 3600,
            "https://api.openai.com/auth": {
                "chatgpt_account_id": "acct_jwt_123"
            }
        }));
        let raw = json!({
            "OPENAI_API_KEY": null,
            "tokens": {
                "access_token": token,
                "refresh_token": "rt_abc"
            }
        })
        .to_string();
        let parsed = parse_auth_json(&raw, AuthSource::Wsl).unwrap();
        assert_eq!(
            parsed,
            LocalOpenAiAuth::ChatGptOAuth {
                access_token: token,
                refresh_token: Some("rt_abc".into()),
                account_id: Some("acct_jwt_123".into()),
                source: AuthSource::Wsl,
            }
        );
    }

    #[test]
    fn parses_codex_api_key_fallback() {
        let raw = json!({
            "OPENAI_API_KEY": "sk-codex-fallback",
            "tokens": null
        })
        .to_string();
        let parsed = parse_auth_json(&raw, AuthSource::Wsl).unwrap();
        assert_eq!(parsed, LocalOpenAiAuth::ApiKey("sk-codex-fallback".into()));
    }

    #[test]
    fn codex_request_payload_lifts_system_to_instructions_and_drops_token_limits() {
        let body = json!({
            "model": "gpt-5.3-codex",
            "messages": [
                {"role": "system", "content": "Follow local evidence."},
                {"role": "user", "content": "Hello"}
            ],
            "max_tokens": 2048,
            "temperature": 0,
            "reasoning_effort": "high"
        });
        let request = codex_request_payload(&body);
        assert_eq!(request["model"], "gpt-5.3-codex");
        assert_eq!(request["instructions"], "Follow local evidence.");
        assert_eq!(request["stream"], true);
        assert_eq!(request["store"], false);
        assert_eq!(request["reasoning"]["effort"], "high");
        assert_eq!(request["input"].as_array().unwrap().len(), 1);
        assert_eq!(request["input"][0]["role"], "user");
        assert!(request.get("max_tokens").is_none());
        assert!(request.get("max_output_tokens").is_none());
        assert!(request.get("temperature").is_none());
    }

    #[tokio::test]
    async fn codex_oauth_streams_responses_and_refreshes_on_401() {
        let _guard = ENV_LOCK.get_or_init(|| tokio::sync::Mutex::new(())).lock().await;
        let dir = tempfile::tempdir().unwrap();
        let initial_token = make_jwt(json!({
            "exp": chrono::Utc::now().timestamp() + 3600,
            "https://api.openai.com/auth": { "chatgpt_account_id": "acct_init" }
        }));
        let refreshed_token = make_jwt(json!({
            "exp": chrono::Utc::now().timestamp() + 7200,
            "https://api.openai.com/auth": { "chatgpt_account_id": "acct_refreshed" }
        }));
        let auth_path = dir.path().join("auth.json");
        std::fs::write(
            &auth_path,
            json!({
                "OPENAI_API_KEY": null,
                "tokens": {
                    "access_token": initial_token,
                    "refresh_token": "rt_old",
                    "account_id": "acct_init"
                }
            })
            .to_string(),
        )
        .unwrap();

        let refresh_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let refresh_url = format!("http://{}/oauth/token", refresh_listener.local_addr().unwrap());
        let refreshed_clone = refreshed_token.clone();
        let refresh_server = std::thread::spawn(move || {
            let (mut socket, _) = refresh_listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let _ = socket.read(&mut buf);
            let body = json!({
                "access_token": refreshed_clone,
                "refresh_token": "rt_new"
            })
            .to_string();
            write!(
                socket,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        });

        let api_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let api_url = format!("http://{}/backend-api/codex", api_listener.local_addr().unwrap());
        let api_server = std::thread::spawn(move || {
            let mut seen_headers = vec![];
            for attempt in 0..2 {
                let (mut socket, _) = api_listener.accept().unwrap();
                let mut bytes = vec![];
                let mut part = [0u8; 4096];
                let headers = loop {
                    let n = socket.read(&mut part).unwrap();
                    bytes.extend_from_slice(&part[..n]);
                    if let Some(end) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
                        let header = String::from_utf8_lossy(&bytes[..end]).into_owned();
                        let length = header
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase()
                                    .strip_prefix("content-length: ")
                                    .and_then(|v| v.parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if bytes.len() >= end + 4 + length {
                            break header;
                        }
                    }
                };
                seen_headers.push(headers.to_ascii_lowercase());
                if attempt == 0 {
                    let body = r#"{"error":{"message":"token expired"}}"#;
                    write!(
                        socket,
                        "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .unwrap();
                } else {
                    let sse = concat!(
                        "event: response.output_text.delta\r\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"OK\"}\r\n\r\n",
                        "event: response.completed\r\ndata: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"OK\"}]}],\"usage\":{\"input_tokens\":5,\"output_tokens\":2}}}\r\n\r\n"
                    );
                    write!(
                        socket,
                        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{sse}",
                        sse.len()
                    )
                    .unwrap();
                }
            }
            seen_headers
        });

        std::env::set_var("CODEX_HOME", dir.path());
        std::env::set_var("CODEX_API_BASE_URL", &api_url);
        std::env::set_var("CODEX_REFRESH_TOKEN_URL_OVERRIDE", &refresh_url);

        let config = ModelConfig {
            url: "https://api.openai.com/v1".into(),
            model: "gpt-5.3-codex".into(),
            ..Default::default()
        };
        let result = test_connection(&Client::builder().no_proxy().build().unwrap(), "answer", &config, "", 5).await;

        std::env::remove_var("CODEX_HOME");
        std::env::remove_var("CODEX_API_BASE_URL");
        std::env::remove_var("CODEX_REFRESH_TOKEN_URL_OVERRIDE");
        invalidate_cache();

        assert_eq!(result.unwrap(), "连接成功");
        refresh_server.join().unwrap();
        let headers = api_server.join().unwrap();
        assert_eq!(headers.len(), 2);
        assert!(headers[0].contains("chatgpt-account-id: acct_init"));
        assert!(headers[1].contains("chatgpt-account-id: acct_refreshed"));
        assert!(headers[1].contains("openai-beta: responses=experimental"));

        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&auth_path).unwrap()).unwrap();
        assert_eq!(saved["tokens"]["access_token"], refreshed_token);
        assert_eq!(saved["tokens"]["refresh_token"], "rt_new");
    }
}
