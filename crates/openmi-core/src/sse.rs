//! Managed AI Proxy SSE streaming client (Zero BYOK).
//!
//! Connects exclusively to the Openmi backend proxy using a Supabase JWT bearer token—
//! DeepSeek and OpenRouter API keys never exist in the desktop client.

use crate::types::{Message, ToolCall, ToolDefinition, TurnResponse};
use async_trait::async_trait;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use thiserror::Error;
use tokio_util::sync::CancellationToken;

/// Errors returned by the managed AI streaming client.
#[derive(Debug, Error)]
pub enum LlmError {
    #[error("authentication failed (HTTP 401): {0}")]
    Unauthorized(String),

    #[error("insufficient credits (HTTP 402): {0}")]
    InsufficientCredits(String),

    #[error("rate limited (HTTP 429): {0}")]
    RateLimited(String),

    #[error("proxy/upstream error (HTTP {status}): {body}")]
    UpstreamError { status: u16, body: String },

    #[error("network error contacting AI proxy: {0}")]
    Network(#[from] reqwest::Error),

    #[error("SSE stream parse error: {0}")]
    StreamParse(String),

    #[error("streaming cancelled")]
    Cancelled,
}

/// Payload sent to the Openmi managed AI proxy (`POST /functions/v1/ai-proxy` or equivalent).
#[derive(Debug, Clone, Serialize)]
pub struct ChatRequest {
    pub model: String,
    pub messages: Vec<Message>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<ToolDefinition>,
    pub stream: bool,
}

/// Abstraction over the streaming LLM backend so `openmi-core` and `openmi-cli` can
/// run against either the live Supabase proxy or deterministic offline mocks.
#[async_trait]
pub trait LlmClient: Send + Sync {
    async fn stream_completion(
        &self,
        request: ChatRequest,
        on_text_delta: &(dyn Fn(String) + Send + Sync),
        cancel: CancellationToken,
    ) -> Result<TurnResponse, LlmError>;
}

/// Real HTTP/SSE client targeting the Openmi Supabase managed proxy.
pub struct ProxySseClient {
    http: reqwest::Client,
    proxy_url: String,
    supabase_jwt: String,
}

impl ProxySseClient {
    /// Creates a new proxy client authenticated with the user's Supabase JWT.
    pub fn new(proxy_url: impl Into<String>, supabase_jwt: impl Into<String>) -> Result<Self, LlmError> {
        let http = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(20))
            .build()?;
        Ok(Self {
            http,
            proxy_url: proxy_url.into(),
            supabase_jwt: supabase_jwt.into(),
        })
    }

    /// Updates the Supabase JWT (e.g. after token refresh).
    pub fn with_token(&self, new_jwt: impl Into<String>) -> Self {
        Self {
            http: self.http.clone(),
            proxy_url: self.proxy_url.clone(),
            supabase_jwt: new_jwt.into(),
        }
    }
}

#[async_trait]
impl LlmClient for ProxySseClient {
    async fn stream_completion(
        &self,
        mut request: ChatRequest,
        on_text_delta: &(dyn Fn(String) + Send + Sync),
        cancel: CancellationToken,
    ) -> Result<TurnResponse, LlmError> {
        request.stream = true;

        let resp = tokio::select! {
            _ = cancel.cancelled() => return Err(LlmError::Cancelled),
            res = self.http
                .post(&self.proxy_url)
                .bearer_auth(&self.supabase_jwt)
                .header("Accept", "text/event-stream")
                .json(&request)
                .send() => res?,
        };

        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            let body = resp.text().await.unwrap_or_default();
            return Err(map_http_error(status, body));
        }

        let mut byte_stream = resp.bytes_stream();
        let mut parser = SseStreamParser::new();

        loop {
            let next_chunk = tokio::select! {
                _ = cancel.cancelled() => return Err(LlmError::Cancelled),
                chunk = byte_stream.next() => chunk,
            };

            match next_chunk {
                Some(Ok(bytes)) => {
                    let deltas = parser.push_bytes(&bytes)?;
                    for text in deltas {
                        on_text_delta(text);
                    }
                    if parser.is_done() {
                        break;
                    }
                }
                Some(Err(err)) => return Err(LlmError::Network(err)),
                None => break,
            }
        }

        Ok(parser.finish())
    }
}

/// Maps HTTP error codes from the Openmi proxy to structured [`LlmError`] variants.
pub fn map_http_error(status: u16, body: String) -> LlmError {
    match status {
        401 => LlmError::Unauthorized(body),
        402 => LlmError::InsufficientCredits(body),
        429 => LlmError::RateLimited(body),
        _ => LlmError::UpstreamError { status, body },
    }
}

/// Stateful OpenAI-compatible SSE stream parser handling partial chunks and streamed tool calls.
#[derive(Debug, Default)]
pub struct SseStreamParser {
    line_buffer: String,
    content: String,
    tool_calls: BTreeMap<usize, PartialToolCall>,
    finish_reason: Option<String>,
    done: bool,
}

#[derive(Debug, Default)]
struct PartialToolCall {
    id: String,
    name: String,
    arguments: String,
}

#[derive(Debug, Deserialize)]
struct SseChunkPayload {
    #[serde(default)]
    choices: Vec<SseChoice>,
}

#[derive(Debug, Deserialize)]
struct SseChoice {
    #[serde(default)]
    delta: SseDelta,
    finish_reason: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct SseDelta {
    content: Option<String>,
    tool_calls: Option<Vec<SseToolCallDelta>>,
}

#[derive(Debug, Deserialize)]
struct SseToolCallDelta {
    #[serde(default)]
    index: usize,
    id: Option<String>,
    function: Option<SseFunctionDelta>,
}

#[derive(Debug, Deserialize)]
struct SseFunctionDelta {
    name: Option<String>,
    arguments: Option<String>,
}

impl SseStreamParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_done(&self) -> bool {
        self.done
    }

    /// Feeds raw bytes from the HTTP response body and returns any new assistant text deltas.
    pub fn push_bytes(&mut self, bytes: &[u8]) -> Result<Vec<String>, LlmError> {
        let text = String::from_utf8_lossy(bytes);
        self.line_buffer.push_str(&text);

        let mut text_deltas = Vec::new();
        while let Some(newline_pos) = self.line_buffer.find('\n') {
            let line = self.line_buffer[..newline_pos]
                .trim_end_matches('\r')
                .to_string();
            self.line_buffer.drain(..=newline_pos);

            if let Some(delta) = self.process_line(&line)? {
                text_deltas.push(delta);
            }
        }
        Ok(text_deltas)
    }

    /// Consumes the parser and returns the assembled [`TurnResponse`].
    pub fn finish(mut self) -> TurnResponse {
        if !self.line_buffer.trim().is_empty() {
            let remaining = std::mem::take(&mut self.line_buffer);
            let _ = self.process_line(remaining.trim());
        }

        let tool_calls = self
            .tool_calls
            .into_values()
            .enumerate()
            .map(|(idx, tc)| {
                let id = if tc.id.is_empty() {
                    format!("call_{idx}")
                } else {
                    tc.id
                };
                ToolCall::new(id, tc.name, tc.arguments)
            })
            .collect();

        TurnResponse {
            content: self.content,
            tool_calls,
            finish_reason: self.finish_reason,
        }
    }

    fn process_line(&mut self, line: &str) -> Result<Option<String>, LlmError> {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with(':') {
            return Ok(None);
        }

        let Some(data) = trimmed.strip_prefix("data:") else {
            return Ok(None);
        };
        let payload = data.trim();
        if payload.is_empty() {
            return Ok(None);
        }
        if payload == "[DONE]" {
            self.done = true;
            return Ok(None);
        }

        let chunk: SseChunkPayload = serde_json::from_str(payload)
            .map_err(|e| LlmError::StreamParse(format!("{e} (payload: {payload})")))?;

        let mut emitted = None;
        for choice in chunk.choices {
            if let Some(reason) = choice.finish_reason {
                self.finish_reason = Some(reason);
            }
            if let Some(text) = choice.delta.content {
                if !text.is_empty() {
                    self.content.push_str(&text);
                    emitted = Some(text);
                }
            }
            if let Some(tc_deltas) = choice.delta.tool_calls {
                for delta in tc_deltas {
                    let entry = self.tool_calls.entry(delta.index).or_default();
                    if let Some(id) = delta.id {
                        entry.id.push_str(&id);
                    }
                    if let Some(func) = delta.function {
                        if let Some(name) = func.name {
                            entry.name.push_str(&name);
                        }
                        if let Some(args) = func.arguments {
                            entry.arguments.push_str(&args);
                        }
                    }
                }
            }
        }

        Ok(emitted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_chunked_sse_text_and_stitched_tool_calls() {
        let mut parser = SseStreamParser::new();

        // Split deliberately across arbitrary byte boundaries
        let stream = concat!(
            ": keep-alive comment\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hello \"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"Openmi!\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_abc\",\"function\":{\"name\":\"read_file\",\"arguments\":\"{\\\"path\\\":\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"src/main.rs\\\"}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n\n",
            "data: [DONE]\n\n"
        );

        let mut deltas = Vec::new();
        for chunk in stream.as_bytes().chunks(17) {
            deltas.extend(parser.push_bytes(chunk).unwrap());
        }

        assert!(parser.is_done());
        assert_eq!(deltas, vec!["Hello ", "Openmi!"]);

        let resp = parser.finish();
        assert_eq!(resp.content, "Hello Openmi!");
        assert_eq!(resp.finish_reason.as_deref(), Some("tool_calls"));
        assert_eq!(resp.tool_calls.len(), 1);
        assert_eq!(resp.tool_calls[0].id, "call_abc");
        assert_eq!(resp.tool_calls[0].function.name, "read_file");
        assert_eq!(
            resp.tool_calls[0].function.arguments,
            r#"{"path":"src/main.rs"}"#
        );
    }

    #[test]
    fn maps_proxy_http_status_codes_correctly() {
        assert!(matches!(
            map_http_error(401, "expired".into()),
            LlmError::Unauthorized(_)
        ));
        assert!(matches!(
            map_http_error(402, "need 3 credits".into()),
            LlmError::InsufficientCredits(_)
        ));
        assert!(matches!(
            map_http_error(429, "slow down".into()),
            LlmError::RateLimited(_)
        ));
        assert!(matches!(
            map_http_error(502, "upstream down".into()),
            LlmError::UpstreamError { status: 502, .. }
        ));
    }
}
