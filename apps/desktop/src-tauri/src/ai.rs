//! Direct AI 的 native 执行核。
//!
//! 冻结的边界（`ADR-desktop-tauri-v1` 第 5 条、`SPEC-desktop-client-v1` DESK-030..033）：
//!
//! - 出站请求只由 Rust 发起，renderer 不获得任何 fetch 能力；
//! - endpoint 与 header 只能来自已保存 Profile 或 native 可信预设，请求 DTO **不携带** endpoint、
//!   header 字面量或 secret 明文，只带稳定的 Profile/preset 身份；
//! - 重定向默认关闭（Profile 未声明时为 0），且跨 origin 绝不携带凭据；
//! - 长流走 `Channel<AiStreamEvent>`，并保证单一终态；
//! - 取消必须真正中止上游 HTTP body，而不只是停止向 renderer 投递。
//!
//! `AiStreamEvent` 与 `AiExecutionResult` 在这里用 serde 镜像 `@mahoshojo/ai-core` 的定义。
//! 镜像体量本身就是风险，因此两侧共用一份 fixture：TypeScript 用 zod schema 校验，
//! Rust 在编译期 `include_str!` 读入并断言不回环丢字段。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio_util::sync::CancellationToken;

use crate::ai_anthropic::AnthropicStreamState;
use crate::ai_google::GoogleStreamState;
use crate::ai_responses::ResponsesStreamState;
use crate::provider_profile::{DirectProviderExecutionProfile, ProviderAdapter};
use crate::provider_target::{validate_credential_purpose, CredentialPurpose};
use crate::secret::SecretStore;
use crate::sse::{SseFrame, SseFrameParser};
use crate::store::LocalStore;
use futures_util::StreamExt;

/// 单个 delta 事件的聚合阈值。太小会把 IPC 变成瓶颈，太大则让首字延迟变差。
const DELTA_FLUSH_CHARS: usize = 48;
const DELTA_FLUSH_INTERVAL: Duration = Duration::from_millis(40);
/// TypeScript 字符串长度按 UTF-16 单元计数，不能用 Rust chars().count() 代替。
/// 共享 fixture 同时对拍此值与 ai-core 的 AI_STREAM_MAX_DELTA_CHARS。
pub(crate) const AI_STREAM_MAX_DELTA_UTF16_UNITS: usize = 65_536;
// Fixed policy mirrored by the shared fixture; no numeric renderer budget is accepted.
pub(crate) const ARENA_INPUT_BYTES: usize = 12 * 1024 * 1024;
pub(crate) const ARENA_OUTPUT_CONTENT_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const ARENA_WIRE_METADATA_BYTES: usize = 16 * 1024;
pub(crate) const ARENA_MAX_WIRE_BYTES: usize =
    ARENA_OUTPUT_CONTENT_BYTES * 6 + ARENA_WIRE_METADATA_BYTES;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum AiRequestKind {
    Arena,
}

fn bounded_delta_chunks(mut remaining: &str) -> impl Iterator<Item = &str> {
    std::iter::from_fn(move || {
        if remaining.is_empty() {
            return None;
        }
        let mut units = 0;
        let mut end = remaining.len();
        for (index, character) in remaining.char_indices() {
            units += character.len_utf16();
            if units > AI_STREAM_MAX_DELTA_UTF16_UNITS {
                end = index;
                break;
            }
        }
        let (chunk, tail) = remaining.split_at(end);
        remaining = tail;
        Some(chunk)
    })
}

#[cfg(test)]
pub(crate) const STREAM_FIXTURE: &str =
    include_str!("../../../../packages/contracts/fixtures/ai-stream-events.json");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum AiExecutionMode {
    DirectLocal,
    DirectRemote,
    Hosted,
    Authoritative,
}

/// 与 `@mahoshojo/ai-core` 的 `AiStreamEvent` 一一对应。
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum AiStreamEvent {
    Started {
        request_id: String,
        contract_version: u32,
        mode: AiExecutionMode,
        sequence: u32,
    },
    TextDelta {
        request_id: String,
        contract_version: u32,
        mode: AiExecutionMode,
        sequence: u32,
        delta: String,
    },
    ReasoningDelta {
        request_id: String,
        contract_version: u32,
        mode: AiExecutionMode,
        sequence: u32,
        delta: String,
    },
    Usage {
        request_id: String,
        contract_version: u32,
        mode: AiExecutionMode,
        sequence: u32,
        usage: AiExecutionUsage,
    },
    Result {
        request_id: String,
        contract_version: u32,
        mode: AiExecutionMode,
        sequence: u32,
        result: AiExecutionResult,
    },
}

impl AiStreamEvent {
    #[cfg(test)]
    pub(crate) fn identity(&self) -> (&str, u32, AiExecutionMode) {
        match self {
            AiStreamEvent::Started {
                request_id,
                contract_version,
                mode,
                ..
            }
            | AiStreamEvent::TextDelta {
                request_id,
                contract_version,
                mode,
                ..
            }
            | AiStreamEvent::ReasoningDelta {
                request_id,
                contract_version,
                mode,
                ..
            }
            | AiStreamEvent::Usage {
                request_id,
                contract_version,
                mode,
                ..
            }
            | AiStreamEvent::Result {
                request_id,
                contract_version,
                mode,
                ..
            } => (request_id, *contract_version, *mode),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExecutionUsage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_tokens: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum AiExecutionFinishReason {
    Stop,
    Length,
    ContentFilter,
    ToolCalls,
    Other,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExecutionOutput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExecutionCompletedResult {
    pub request_id: String,
    pub contract_version: u32,
    pub mode: AiExecutionMode,
    pub output: AiExecutionOutput,
    pub finish_reason: AiExecutionFinishReason,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<AiExecutionUsage>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExecutionErrorPayload {
    pub code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retryable: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExecutionFailedResult {
    pub request_id: String,
    pub contract_version: u32,
    pub mode: AiExecutionMode,
    pub error: AiExecutionErrorPayload,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExecutionCancelledResult {
    pub request_id: String,
    pub contract_version: u32,
    pub mode: AiExecutionMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(
    tag = "status",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum AiExecutionResult {
    Completed(AiExecutionCompletedResult),
    Failed(AiExecutionFailedResult),
    Cancelled(AiExecutionCancelledResult),
}

// ---------------------------------------------------------------------------
// 请求
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExecutionMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ThinkingEffort {
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "lowercase", deny_unknown_fields)]
pub enum ThinkingOverride {
    Default {},
    Disabled {},
    Enabled {
        #[serde(
            default,
            deserialize_with = "present_thinking_value",
            skip_serializing_if = "Option::is_none"
        )]
        effort: Option<ThinkingEffort>,
    },
}

// Optional fields may be absent. JSON null is not a valid mode or effort.
fn present_thinking_value<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

fn unsupported_thinking() -> DirectAiError {
    DirectAiError::new(
        DirectAiErrorCode::UnsupportedRequest,
        "unsupported thinking setting",
    )
}

impl ThinkingOverride {
    fn effort(self, default: Option<ThinkingEffort>) -> Result<&'static str, DirectAiError> {
        match self {
            Self::Disabled {} => Ok("none"),
            Self::Enabled { effort } => {
                Ok(match effort.or(default).ok_or_else(unsupported_thinking)? {
                    ThinkingEffort::Minimal => "minimal",
                    ThinkingEffort::Low => "low",
                    ThinkingEffort::Medium => "medium",
                    ThinkingEffort::High => "high",
                    ThinkingEffort::Xhigh => "xhigh",
                    ThinkingEffort::Max => "max",
                })
            }
            Self::Default {} => Err(unsupported_thinking()),
        }
    }
}

/// 与 `@mahoshojo/contracts` 的 `AiExecutionRequest` 对应。
///
/// 标了 `deny_unknown_fields`：renderer 不得携带 native 不解析的字段。
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AiExecutionRequest {
    pub request_id: String,
    pub contract_version: u32,
    pub mode: AiExecutionMode,
    pub messages: Vec<AiExecutionMessage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_kind: Option<AiRequestKind>,
    /// Resource evidence, never prompt equivalence, endpoint or signature authority.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arena_input_json: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub max_output_tokens: Option<u32>,
    #[serde(
        default,
        deserialize_with = "present_thinking_value",
        skip_serializing_if = "Option::is_none"
    )]
    pub thinking: Option<ThinkingOverride>,
    #[serde(default)]
    pub temperature: Option<f64>,
    #[serde(default)]
    pub response_format: Option<String>,
}

/// Validate the frozen source JSON separately from formatted messages. Existing Direct
/// messages have no total byte limit; this does not claim an entire-IPC 12 MiB cap.
pub(crate) fn validate_request_resources(
    request: &AiExecutionRequest,
) -> Result<(), DirectAiError> {
    let invalid = || {
        DirectAiError::new(
            DirectAiErrorCode::UnsupportedRequest,
            "invalid Arena Direct resource evidence",
        )
    };
    match request.request_kind {
        None => {
            if request.arena_input_json.is_some() {
                return Err(invalid());
            }
        }
        Some(AiRequestKind::Arena) => {
            if !matches!(
                request.mode,
                AiExecutionMode::DirectLocal | AiExecutionMode::DirectRemote
            ) {
                return Err(invalid());
            }
            if is_blank_output(&request.request_id)
                || request.request_id.encode_utf16().count() > 256
            {
                return Err(invalid());
            }
            let raw = request.arena_input_json.as_deref().ok_or_else(invalid)?;
            if raw.len() > ARENA_INPUT_BYTES {
                return Err(invalid());
            }
            let input: serde_json::Value = serde_json::from_str(raw).map_err(|_| invalid())?;
            let input = input.as_object().ok_or_else(invalid)?;
            let min = match input.get("mode").and_then(|v| v.as_str()) {
                Some("classic" | "kizuna") => 2,
                Some("daily") => 1,
                Some("scenario") if input.get("scenario").is_some_and(|v| v.is_object()) => 1,
                _ => return Err(invalid()),
            };
            let combatants = input
                .get("combatants")
                .and_then(|v| v.as_array())
                .ok_or_else(invalid)?;
            if !(min..=32).contains(&combatants.len()) {
                return Err(invalid());
            }
            let mut references = 0;
            for key in [
                "auxScenarios",
                "materials",
                "questionnaires",
                "narrativeHistory",
            ] {
                if let Some(value) = input.get(key) {
                    references += value.as_array().ok_or_else(invalid)?.len();
                }
            }
            if references > 256 {
                return Err(invalid());
            }
            if let Some(value) = input.get("adjudicationEvents") {
                if value.as_array().ok_or_else(invalid)?.len() > 100 {
                    return Err(invalid());
                }
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum DirectAiErrorCode {
    ProfileNotFound,
    ProfileRejected,
    MissingSecret,
    SecretStoreUnavailable,
    UnsupportedRequest,
    UpstreamUnavailable,
    UpstreamRejected,
    StreamProtocol,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectAiError {
    pub code: DirectAiErrorCode,
    pub message: String,
    /// 上游自述映射出的契约错误码。仅在能从 Provider 响应中确定时存在。
    pub contract_code: Option<String>,
}

impl DirectAiError {
    pub(crate) fn new(code: DirectAiErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            contract_code: None,
        }
    }
}

// ---------------------------------------------------------------------------
// 取消注册表
// ---------------------------------------------------------------------------

/// `requestId -> CancellationToken`。
///
/// 取消必须真正中止上游 HTTP body，因此需要 Rust 侧持有可 drop 的取消句柄，
/// 而不是依赖"renderer 不再监听 Channel"。
#[derive(Clone, Default)]
pub struct RequestRegistry {
    entries: Arc<Mutex<HashMap<String, CancellationToken>>>,
}

impl RequestRegistry {
    /// Hold the registration lock only while starting the installer. New Direct jobs
    /// cannot slip between the idle check and the process exit.
    pub(crate) fn while_idle<T>(&self, action: impl FnOnce() -> T) -> Result<T, ()> {
        let guard = self.entries.try_lock().map_err(|_| ())?;
        if !guard.is_empty() {
            return Err(());
        }
        Ok(action())
    }

    pub fn register(&self, request_id: &str) -> Result<CancellationToken, DirectAiError> {
        let mut guard = self.entries.lock().map_err(|_| {
            DirectAiError::new(DirectAiErrorCode::Failed, "request registry poisoned")
        })?;
        if guard.contains_key(request_id) {
            return Err(DirectAiError::new(
                DirectAiErrorCode::UnsupportedRequest,
                "request id is already in flight",
            ));
        }
        let token = CancellationToken::new();
        guard.insert(request_id.to_string(), token.clone());
        Ok(token)
    }

    pub fn finish(&self, request_id: &str) {
        if let Ok(mut guard) = self.entries.lock() {
            guard.remove(request_id);
        }
    }

    /// 取消一个在途请求。返回是否命中。
    pub fn cancel(&self, request_id: &str) -> bool {
        match self.entries.lock() {
            Ok(guard) => match guard.get(request_id) {
                Some(token) => {
                    token.cancel();
                    true
                }
                None => false,
            },
            Err(_) => false,
        }
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.entries.lock().map(|guard| guard.len()).unwrap_or(0)
    }
}

// ---------------------------------------------------------------------------
// 上游事件映射
// ---------------------------------------------------------------------------

/// 上游 usage 的原始形状。
///
/// **不能**直接用 `AiExecutionUsage` 反序列化：OpenAI-compatible 家族实际发送的是
/// `prompt_tokens` / `completion_tokens` 这类 snake_case 字段，而我们的契约形状是
/// camelCode 的 `inputTokens` / `outputTokens`。直接反序列化会因为 `#[serde(default)]`
/// 而静默变成全 None——一个不会报错、只会让 token 统计消失的缺陷。
#[derive(Debug, Clone, Default, Deserialize)]
struct UpstreamUsage {
    #[serde(default)]
    prompt_tokens: Option<u64>,
    #[serde(default)]
    completion_tokens: Option<u64>,
    #[serde(default)]
    reasoning_tokens: Option<u64>,
    #[serde(default)]
    completion_tokens_details: Option<UpstreamCompletionTokensDetails>,
    #[serde(default)]
    total_tokens: Option<u64>,
    #[serde(default)]
    prompt_tokens_details: Option<UpstreamPromptTokensDetails>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct UpstreamPromptTokensDetails {
    #[serde(default)]
    cached_tokens: Option<u64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct UpstreamCompletionTokensDetails {
    #[serde(default)]
    reasoning_tokens: Option<u64>,
}

impl UpstreamUsage {
    fn into_contract(self) -> AiExecutionUsage {
        AiExecutionUsage {
            input_tokens: self.prompt_tokens,
            output_tokens: self.completion_tokens,
            // 标准 nested 字段优先（包括显式 0）；缺失/null 时兼容旧顶层扩展。
            reasoning_tokens: self
                .completion_tokens_details
                .and_then(|details| details.reasoning_tokens)
                .or(self.reasoning_tokens),
            cached_input_tokens: self
                .prompt_tokens_details
                .and_then(|details| details.cached_tokens),
            total_tokens: self.total_tokens,
        }
    }
}

#[derive(Debug, Deserialize)]
struct UpstreamChunk {
    #[serde(default)]
    choices: Vec<UpstreamChoice>,
    #[serde(default)]
    usage: Option<UpstreamUsage>,
    #[serde(default)]
    error: Option<UpstreamError>,
}

#[derive(Debug, Deserialize)]
struct UpstreamChoice {
    #[serde(default)]
    delta: UpstreamDelta,
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct UpstreamDelta {
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    reasoning_content: Option<String>,
    #[serde(default)]
    reasoning: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UpstreamError {
    #[serde(default)]
    r#type: Option<String>,
    #[serde(default)]
    code: Option<String>,
}

/// 正常完整帧与 EOF 尾帧必须共用折叠逻辑，避免尾部漏掉错误、usage 或推理。
#[derive(Clone, Copy, PartialEq, Eq)]
enum StreamProtocol {
    Chat,
    Responses,
    Anthropic,
    Google,
}

enum StreamProtocolState {
    Chat,
    Responses(ResponsesStreamState),
    Anthropic(AnthropicStreamState),
    Google(GoogleStreamState),
}
impl StreamProtocolState {
    fn is_completed(&self, parser: &SseFrameParser) -> bool {
        match self {
            Self::Chat => parser.is_done(),
            Self::Responses(state) => state.is_completed(),
            Self::Anthropic(state) => state.is_completed(),
            // GenerateContent must keep reading through normal EOF, including tail usage.
            Self::Google(_) => false,
        }
    }
}

struct UpstreamStreamState {
    protocol: StreamProtocolState,
    text: String,
    reasoning: String,
    pending_text: String,
    pending_reasoning: String,
    usage: Option<AiExecutionUsage>,
    finish_reason: AiExecutionFinishReason,
}

impl UpstreamStreamState {
    fn consume_frame(
        &mut self,
        frame: SseFrame,
        request: &AiExecutionRequest,
        sequence: &mut u32,
        on_event: &dyn EventSink,
    ) -> Result<(), DirectAiError> {
        let SseFrame::Data(payload) = frame;
        let budget = (request.request_kind == Some(AiRequestKind::Arena))
            .then_some(ARENA_OUTPUT_CONTENT_BYTES);
        let delta = match &mut self.protocol {
            StreamProtocolState::Chat => None,
            StreamProtocolState::Responses(state) => {
                let delta = state.consume(&payload, budget)?;
                Some((
                    delta.text,
                    delta.reasoning,
                    delta.usage,
                    state.is_completed(),
                ))
            }
            StreamProtocolState::Anthropic(state) => {
                let delta = state.consume(&payload, budget)?;
                Some((
                    delta.text,
                    delta.reasoning,
                    delta.usage,
                    state.is_completed(),
                ))
            }
            StreamProtocolState::Google(state) => {
                let delta = state.consume(&payload, budget)?;
                Some((delta.text, delta.reasoning, delta.usage, false))
            }
        };
        if let Some((text, reasoning, usage, completed)) = delta {
            self.text.push_str(&text);
            self.pending_text.push_str(&text);
            self.reasoning.push_str(&reasoning);
            self.pending_reasoning.push_str(&reasoning);
            if let Some(usage) = usage {
                emit_event(
                    on_event,
                    AiStreamEvent::Usage {
                        request_id: request.request_id.clone(),
                        contract_version: request.contract_version,
                        mode: request.mode,
                        sequence: *sequence,
                        usage: usage.clone(),
                    },
                )?;
                *sequence += 1;
                self.usage = Some(usage);
            }
            if completed {
                self.finish_reason = AiExecutionFinishReason::Stop;
            }
            return Ok(());
        }
        let chunk: UpstreamChunk = serde_json::from_str(&payload).map_err(|_| {
            // serde invalid-type 错误可能引用任意上游值，包括回显的凭据。
            DirectAiError::new(
                DirectAiErrorCode::StreamProtocol,
                "upstream sent an unreadable event",
            )
        })?;
        if let Some(error) = chunk.error {
            return Err(DirectAiError {
                code: DirectAiErrorCode::UpstreamRejected,
                // 上游诊断不可信，可能回显 Authorization 或自定义 secret header。
                message: "upstream reported an error; check the provider settings or try again"
                    .to_string(),
                contract_code: Some(map_error_code(
                    error.r#type.as_deref().or(error.code.as_deref()),
                )),
            });
        }
        if let Some(reported_usage) = chunk.usage {
            let usage = reported_usage.into_contract();
            emit_event(
                on_event,
                AiStreamEvent::Usage {
                    request_id: request.request_id.clone(),
                    contract_version: request.contract_version,
                    mode: request.mode,
                    sequence: *sequence,
                    usage: usage.clone(),
                },
            )?;
            *sequence += 1;
            self.usage = Some(usage);
        }
        for choice in chunk.choices {
            let reasoning = choice.delta.reasoning_content.or(choice.delta.reasoning);
            let text = choice.delta.content;
            // Reject the overflowing delta as a whole; preserve already accepted bytes.
            let bytes =
                reasoning.as_ref().map_or(0, |s| s.len()) + text.as_ref().map_or(0, |s| s.len());
            let overflow = request.request_kind == Some(AiRequestKind::Arena)
                && self.text.len() + self.reasoning.len() + bytes > ARENA_OUTPUT_CONTENT_BYTES;
            if overflow {
                return Err(DirectAiError {
                    code: DirectAiErrorCode::StreamProtocol,
                    message: "upstream output exceeded the fixed content budget".into(),
                    contract_code: Some("output-too-large".into()),
                });
            }
            if let Some(delta) = reasoning {
                self.reasoning.push_str(&delta);
                self.pending_reasoning.push_str(&delta);
            }
            if let Some(delta) = text {
                self.text.push_str(&delta);
                self.pending_text.push_str(&delta);
            }
            if choice.finish_reason.is_some() {
                self.finish_reason = map_finish_reason(choice.finish_reason.as_deref());
            }
        }
        Ok(())
    }
}

/// 对齐 TS 权威 schema 的 `String.trim()` 空白判定，不改写有效输出。
pub(crate) fn is_blank_output(value: &str) -> bool {
    value.chars().all(|c| {
        matches!(c,
            '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}' |
            '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' |
            '\u{205f}' | '\u{3000}' | '\u{feff}'
        )
    })
}

fn map_finish_reason(value: Option<&str>) -> AiExecutionFinishReason {
    match value {
        Some("stop") => AiExecutionFinishReason::Stop,
        Some("length") => AiExecutionFinishReason::Length,
        Some("content_filter") => AiExecutionFinishReason::ContentFilter,
        Some("tool_calls") => AiExecutionFinishReason::ToolCalls,
        _ => AiExecutionFinishReason::Other,
    }
}

fn map_error_code(value: Option<&str>) -> String {
    match value {
        Some("rate_limit_exceeded") | Some("rate_limit_error") => "rate-limited",
        Some("invalid_api_key") | Some("authentication_error") | Some("unauthorized") => {
            "authentication-failed"
        }
        Some("permission_denied") => "permission-denied",
        Some("content_filter") | Some("content_policy_violation") => "content-filtered",
        Some("context_length_exceeded") | Some("model_length") => "output-too-large",
        _ => "internal-error",
    }
    .to_string()
}

// ---------------------------------------------------------------------------
// 出站执行
// ---------------------------------------------------------------------------

const ANTHROPIC_VERSION: &str = "2026-10-21";
const ANTHROPIC_DEFAULT_MAX_TOKENS: u32 = 4096;

/// Only native target authority may choose a wire field. A custom profile cannot
/// opt in by copying a preset's name, model ID or endpoint.
pub(crate) fn build_direct_request_body(
    profile: &DirectProviderExecutionProfile,
    request: &AiExecutionRequest,
    purpose: &CredentialPurpose,
) -> Result<serde_json::Value, DirectAiError> {
    let Some(setting @ (ThinkingOverride::Enabled { .. } | ThinkingOverride::Disabled {})) =
        request.thinking
    else {
        return build_request_body(profile, request);
    };
    let CredentialPurpose::TrustedPreset { provider_id } = purpose else {
        return Err(unsupported_thinking());
    };
    if profile.adapter != ProviderAdapter::OpenaiCompatible
        || request.model_id.as_deref() != Some(profile.model_id.as_str())
    {
        return Err(unsupported_thinking());
    }
    let preset = crate::provider_target::resolve_hosted_preset(provider_id, &profile.model_id)
        .map_err(|_| unsupported_thinking())?;
    let capability = preset
        .thinking(&profile.model_id)
        .ok_or_else(unsupported_thinking)?;
    if matches!(setting, ThinkingOverride::Disabled {}) && !capability.can_disable {
        return Err(unsupported_thinking());
    }
    let mut body = build_request_body(profile, request)?;
    match (provider_id.as_str(), capability.adapter.as_str()) {
        ("deepseek", "deepseek-thinking-toggle") => {
            let mode = match setting {
                ThinkingOverride::Enabled { effort: None } => "enabled",
                ThinkingOverride::Disabled {} => "disabled",
                _ => return Err(unsupported_thinking()),
            };
            body["thinking"] = serde_json::json!({ "type": mode });
        }
        ("openrouter", "openai-reasoning-effort")
        | ("google-cloudflare", "google-thinking-level" | "google-thinking-budget") => {
            let effort = setting.effort(Some(ThinkingEffort::Medium))?;
            if effort != "none" && !capability.efforts.iter().any(|allowed| allowed == effort) {
                return Err(unsupported_thinking());
            }
            if provider_id == "openrouter" {
                body["reasoning"] = serde_json::json!({ "effort": effort });
            } else {
                body["reasoning_effort"] = serde_json::json!(effort);
            }
        }
        _ => return Err(unsupported_thinking()),
    }
    Ok(body)
}

/// 按保存的 Profile 选择无状态协议，不透传 renderer 自定义协议字段。
fn build_request_body(
    profile: &DirectProviderExecutionProfile,
    request: &AiExecutionRequest,
) -> Result<serde_json::Value, DirectAiError> {
    if profile.adapter == ProviderAdapter::Google {
        let invalid = || {
            DirectAiError::new(DirectAiErrorCode::UnsupportedRequest,
            "GenerateContent requires leading system instructions followed by text user/model turns and supported generation settings")
        };
        let first_turn = request
            .messages
            .iter()
            .position(|message| message.role != "system")
            .ok_or_else(invalid)?;
        let turns = &request.messages[first_turn..];
        if turns
            .iter()
            .any(|message| !matches!(message.role.as_str(), "user" | "assistant"))
            || request.max_output_tokens == Some(0)
            || request
                .temperature
                .is_some_and(|value| !value.is_finite() || !(0.0..=2.0).contains(&value))
            || request
                .response_format
                .as_deref()
                .is_some_and(|value| !matches!(value, "text" | "json"))
        {
            return Err(invalid());
        }
        let mut system = request.messages[..first_turn]
            .iter()
            .map(|message| serde_json::json!({"text":message.content}))
            .collect::<Vec<_>>();
        let mut config = serde_json::Map::new();
        if let Some(value) = request.max_output_tokens {
            config.insert("maxOutputTokens".into(), serde_json::json!(value));
        }
        if let Some(value) = request.temperature {
            config.insert("temperature".into(), serde_json::json!(value));
        }
        if request.response_format.as_deref() == Some("json") {
            config.insert(
                "responseMimeType".into(),
                serde_json::json!("application/json"),
            );
            system.push(serde_json::json!({"text":"Return only valid JSON matching the requested structure. Do not include Markdown fences or commentary."}));
        }
        let mut body = serde_json::json!({"contents":turns.iter().map(|message|
            serde_json::json!({"role":if message.role == "assistant" {"model"} else {"user"}, "parts":[{"text":message.content}]})).collect::<Vec<_>>()});
        if !system.is_empty() {
            body["systemInstruction"] = serde_json::json!({"parts":system});
        }
        if !config.is_empty() {
            body["generationConfig"] = serde_json::Value::Object(config);
        }
        // Thinking controls are deliberately not guessed from arbitrary custom model names.
        return Ok(body);
    }
    if profile.adapter == ProviderAdapter::Anthropic {
        let invalid = || {
            DirectAiError::new(
            DirectAiErrorCode::UnsupportedRequest,
            "Messages requires leading system instructions followed by user/assistant turns, starting and ending with user",
        )
        };
        let first_turn = request
            .messages
            .iter()
            .position(|message| message.role != "system")
            .ok_or_else(invalid)?;
        let turns = &request.messages[first_turn..];
        if turns.first().is_none_or(|message| message.role != "user")
            || turns.last().is_none_or(|message| message.role != "user")
            || turns
                .iter()
                .any(|message| !matches!(message.role.as_str(), "user" | "assistant"))
        {
            return Err(invalid());
        }
        let max_tokens = request
            .max_output_tokens
            .unwrap_or(ANTHROPIC_DEFAULT_MAX_TOKENS);
        if max_tokens == 0 {
            return Err(DirectAiError::new(
                DirectAiErrorCode::UnsupportedRequest,
                "Messages max output tokens must be positive",
            ));
        }
        if request
            .response_format
            .as_deref()
            .is_some_and(|format| !matches!(format, "text" | "json"))
        {
            return Err(DirectAiError::new(
                DirectAiErrorCode::UnsupportedRequest,
                "Messages supports text or locally validated JSON output",
            ));
        }
        let mut system = request.messages[..first_turn]
            .iter()
            .map(|message| serde_json::json!({ "type": "text", "text": message.content }))
            .collect::<Vec<_>>();
        if request.response_format.as_deref() == Some("json") {
            // A text instruction, not a provider structured-output guarantee. The existing
            // consumer must still validate JSON/schema before committing the generated card.
            system.push(serde_json::json!({ "type": "text", "text":
                "Return only valid JSON matching the requested structure. Do not include Markdown fences or commentary." }));
        }
        let mut body = serde_json::json!({
            "model": request.model_id.as_deref().unwrap_or(&profile.model_id),
            "messages": turns.iter().map(|message|
                serde_json::json!({ "role": message.role, "content": message.content }))
                .collect::<Vec<_>>(),
            "stream": true,
            "max_tokens": max_tokens,
        });
        if !system.is_empty() {
            body["system"] = serde_json::json!(system);
        }
        // API version 2026-10-21 rejects temperature/top_p/top_k on every model.
        // This declared adapter policy applies before the first request, never as a retry.
        return Ok(body);
    }
    if profile.adapter == ProviderAdapter::OpenaiResponses {
        let mut body = serde_json::json!({
            "model": request.model_id.as_deref().unwrap_or(&profile.model_id),
            "input": request.messages.iter()
                .map(|message| serde_json::json!({ "role": message.role, "content": message.content }))
                .collect::<Vec<_>>(),
            "stream": true,
            "store": false,
        });
        if let Some(max_tokens) = request.max_output_tokens {
            body["max_output_tokens"] = serde_json::json!(max_tokens);
        }
        if let Some(temperature) = request.temperature {
            body["temperature"] = serde_json::json!(temperature);
        }
        if request.response_format.as_deref() == Some("json") {
            body["text"] = serde_json::json!({ "format": { "type": "json_object" } });
        }
        return Ok(body);
    }
    let mut body = serde_json::json!({
        "model": request.model_id.as_deref().unwrap_or(&profile.model_id),
        "messages": request
            .messages
            .iter()
            .map(|message| serde_json::json!({ "role": message.role, "content": message.content }))
            .collect::<Vec<_>>(),
        "stream": true,
        "stream_options": { "include_usage": true },
    });

    if let Some(max_tokens) = request.max_output_tokens {
        body["max_tokens"] = serde_json::json!(max_tokens);
    }
    if let Some(temperature) = request.temperature {
        body["temperature"] = serde_json::json!(temperature);
    }
    if request.response_format.as_deref() == Some("json") {
        body["response_format"] = serde_json::json!({ "type": "json_object" });
    }
    Ok(body)
}

fn build_endpoint(
    profile: &DirectProviderExecutionProfile,
    model_id: &str,
) -> Result<url::Url, DirectAiError> {
    let mut endpoint = url::Url::parse(&profile.base_url).map_err(|_| {
        DirectAiError::new(
            DirectAiErrorCode::ProfileRejected,
            "profile base URL is invalid",
        )
    })?;
    if profile.adapter == ProviderAdapter::Google {
        let model_id = model_id.strip_prefix("models/").unwrap_or(model_id);
        if model_id.trim().is_empty()
            || matches!(model_id, "." | "..")
            || model_id.contains(['/', '\\', '?', '#'])
            || model_id.chars().any(char::is_control)
        {
            return Err(DirectAiError::new(
                DirectAiErrorCode::UnsupportedRequest,
                "GenerateContent model ID must be one model resource component",
            ));
        }
        // Encode the entire component, including ':' and '%', so custom identifiers
        // cannot inject another action, URL query or resource path.
        const COMPONENT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
            .remove(b'-')
            .remove(b'_')
            .remove(b'.')
            .remove(b'~');
        let model = percent_encoding::utf8_percent_encode(model_id, COMPONENT);
        let path = format!(
            "{}/models/{model}:streamGenerateContent",
            endpoint.path().trim_end_matches('/')
        );
        endpoint.set_path(&path);
        endpoint.set_query(Some("alt=sse"));
        endpoint.set_fragment(None);
        return Ok(endpoint);
    }
    // 必须按路径**追加**而不是用 Url::join：base 形如 `.../v1` 时，join 会把 `v1`
    // 当成文件名替换掉，得到 `/chat/completions`，从而丢掉 OpenAI-compatible 根路径。
    let base_path = endpoint.path().trim_end_matches('/');
    let path = match profile.adapter {
        ProviderAdapter::OpenaiResponses => "responses",
        ProviderAdapter::Anthropic => "messages",
        _ => "chat/completions",
    };
    endpoint.set_path(&format!("{base_path}/{path}"));
    // Profile 的 baseUrl 是 API 根。显式清空 query 与 fragment，避免用户误配的查询参数
    // 把凭据带到意料之外的位置。
    endpoint.set_query(None);
    endpoint.set_fragment(None);
    Ok(endpoint)
}

/// 组装出站 header。
///
/// 凭据只在这里、只在 Rust 内部被解引用。返回值不进入日志、不进入事件流。
#[cfg(test)]
fn build_headers(
    profile: &DirectProviderExecutionProfile,
    secrets: &dyn SecretStore,
) -> Result<reqwest::header::HeaderMap, DirectAiError> {
    build_headers_for_purpose(profile, secrets, &CredentialPurpose::Custom)
}

pub(crate) fn build_headers_for_purpose(
    profile: &DirectProviderExecutionProfile,
    secrets: &dyn SecretStore,
    purpose: &CredentialPurpose,
) -> Result<reqwest::header::HeaderMap, DirectAiError> {
    validate_credential_purpose(profile, purpose).map_err(|_| {
        DirectAiError::new(
            DirectAiErrorCode::ProfileRejected,
            "credential purpose does not match provider target",
        )
    })?;
    let anthropic = profile.adapter == ProviderAdapter::Anthropic;
    let google = profile.adapter == ProviderAdapter::Google;
    if google {
        crate::provider_profile::validate_google_headers(profile).map_err(|_| {
            DirectAiError::new(
                DirectAiErrorCode::ProfileRejected,
                "GenerateContent headers conflict with protocol policy or API key authentication",
            )
        })?;
    }
    if anthropic {
        for (name, value) in profile.public_headers.iter().flatten() {
            let required = match name.to_ascii_lowercase().as_str() {
                "anthropic-version" => Some(ANTHROPIC_VERSION),
                "accept" => Some("text/event-stream"),
                "content-type" => Some("application/json"),
                _ => None,
            };
            if required.is_some_and(|required| value != required) {
                return Err(DirectAiError::new(
                    DirectAiErrorCode::ProfileRejected,
                    "Messages protocol headers conflict with the fixed adapter policy",
                ));
            }
        }
        let mut names = std::collections::HashSet::new();
        for name in profile
            .secret_header_refs
            .iter()
            .flatten()
            .map(|(name, _)| name)
        {
            let name = name.to_ascii_lowercase();
            if !names.insert(name.clone())
                || matches!(
                    name.as_str(),
                    "anthropic-version" | "accept" | "content-type"
                )
                || (name == "x-api-key" && profile.api_key_ref.is_some())
            {
                return Err(DirectAiError::new(DirectAiErrorCode::ProfileRejected,
                    "Messages secret headers conflict with protocol headers or API key authentication"));
            }
        }
    }
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::ACCEPT,
        reqwest::header::HeaderValue::from_static("text/event-stream"),
    );
    headers.insert(
        reqwest::header::CONTENT_TYPE,
        reqwest::header::HeaderValue::from_static("application/json"),
    );

    for (name, value) in profile.public_headers.clone().unwrap_or_default() {
        let header_name =
            reqwest::header::HeaderName::from_bytes(name.as_bytes()).map_err(|_| {
                DirectAiError::new(
                    DirectAiErrorCode::ProfileRejected,
                    "invalid public header name",
                )
            })?;
        let header_value = reqwest::header::HeaderValue::from_str(&value).map_err(|_| {
            DirectAiError::new(
                DirectAiErrorCode::ProfileRejected,
                "invalid public header value",
            )
        })?;
        headers.insert(header_name, header_value);
    }

    if anthropic {
        headers.insert(
            "anthropic-version",
            reqwest::header::HeaderValue::from_static(ANTHROPIC_VERSION),
        );
    }

    if let Some(secret_ref) = &profile.api_key_ref {
        let value = secrets
            .resolve(secret_ref)
            .map_err(|_| {
                DirectAiError::new(
                    DirectAiErrorCode::SecretStoreUnavailable,
                    "暂时无法读取本机系统凭据，请稍后重试。",
                )
            })?
            .ok_or_else(|| {
                DirectAiError::new(
                    DirectAiErrorCode::MissingSecret,
                    "所选连接的 API Key 凭据缺失，请在 AI 连接设置中重新录入。",
                )
            })?;
        let value = crate::secret::normalize_provider_api_key(&value).ok_or_else(|| {
            DirectAiError::new(
                DirectAiErrorCode::ProfileRejected,
                "已保存的 API Key 格式无效，请检查是否含有换行或控制字符。",
            )
        })?;
        headers.insert(
            if anthropic {
                reqwest::header::HeaderName::from_static("x-api-key")
            } else if google {
                reqwest::header::HeaderName::from_static("x-goog-api-key")
            } else {
                reqwest::header::AUTHORIZATION
            },
            reqwest::header::HeaderValue::from_str(&if anthropic || google {
                value.to_owned()
            } else {
                format!("Bearer {value}")
            })
            .map_err(|_| {
                DirectAiError::new(
                    DirectAiErrorCode::ProfileRejected,
                    "已保存的 API Key 无法用于请求，请检查格式后重新录入。",
                )
            })?,
        );
    }

    for (name, secret_ref) in profile.secret_header_refs.clone().unwrap_or_default() {
        let value = secrets
            .resolve(&secret_ref)
            .map_err(|_| {
                DirectAiError::new(
                    DirectAiErrorCode::SecretStoreUnavailable,
                    "暂时无法读取本机保存的请求凭据，请稍后重试。",
                )
            })?
            .ok_or_else(|| {
                DirectAiError::new(
                    DirectAiErrorCode::MissingSecret,
                    "no secret is stored for a configured header",
                )
            })?;
        let header_name =
            reqwest::header::HeaderName::from_bytes(name.as_bytes()).map_err(|_| {
                DirectAiError::new(
                    DirectAiErrorCode::ProfileRejected,
                    "invalid secret header name",
                )
            })?;
        let header_value = reqwest::header::HeaderValue::from_str(&value).map_err(|_| {
            DirectAiError::new(
                DirectAiErrorCode::ProfileRejected,
                "stored secret header is not a valid header value",
            )
        })?;
        headers.insert(header_name, header_value);
    }

    Ok(headers)
}

/// 构造一个 `reqwest::Client`。重定向策略由 Profile 决定，缺省为完全不跟随。
pub fn build_http_client(max_redirects: u8) -> Result<reqwest::Client, DirectAiError> {
    let mut builder = reqwest::Client::builder()
        // 不读取环境代理：Direct 出站不应被机器上的 HTTP_PROXY 改写目标。
        .no_proxy()
        // Direct 不占用本站服务器资源，默认不设应用层连接或总时长硬超时；
        // 等待响应头和读取 body 都由同一取消令牌中止。
        .user_agent(concat!("MahoShojo-Desktop/", env!("CARGO_PKG_VERSION")));
    builder = if max_redirects == 0 {
        builder.redirect(reqwest::redirect::Policy::none())
    } else {
        let limited = reqwest::redirect::Policy::limited(max_redirects as usize);
        builder.redirect(reqwest::redirect::Policy::custom(move |attempt| {
            // 限次不是同源策略：reqwest 只移除固定名称的敏感头，不能保护
            // Profile 的任意 secretHeaderRefs，也不能阻止 prompt body 跨源。
            if attempt
                .previous()
                .first()
                .is_none_or(|origin| origin.origin() != attempt.url().origin())
            {
                attempt.stop()
            } else {
                limited.redirect(attempt)
            }
        }))
    };
    builder
        .build()
        .map_err(|_| DirectAiError::new(DirectAiErrorCode::Failed, "cannot build the HTTP client"))
}

fn map_http_status(status: reqwest::StatusCode) -> DirectAiErrorCode {
    // 5xx 视为"上游暂时不可用"（可重试），其余非 2xx 视为"上游拒绝"（换凭据或换参数才有用）。
    if status.is_server_error() {
        DirectAiErrorCode::UpstreamUnavailable
    } else {
        DirectAiErrorCode::UpstreamRejected
    }
}

/// 流事件的汇。
///
/// 抽象成 trait 而不是直接用 `Channel`：流折叠逻辑（delta 聚合、单一终态、取消）必须能在
/// 没有 Tauri 运行时的测试里被完整驱动。把 IPC 留在实现层，才能对"取消真的中止了上游"
/// 写端到端断言，而不是只能靠 code review。
pub trait EventSink: Sync {
    // 需要 Sync：\&dyn EventSink\ 会跨 await 点被持有，因此必须随 future 一起是 Send。
    fn send(&self, event: AiStreamEvent) -> Result<(), ()>;
}

impl EventSink for Channel<AiStreamEvent> {
    fn send(&self, event: AiStreamEvent) -> Result<(), ()> {
        Channel::send(self, event).map_err(|_| ())
    }
}

fn emit_event(on_event: &dyn EventSink, event: AiStreamEvent) -> Result<(), DirectAiError> {
    on_event.send(event).map_err(|_| {
        DirectAiError::new(DirectAiErrorCode::Cancelled, "the event channel was closed")
    })
}

#[allow(clippy::too_many_arguments)]
fn emit_terminal(
    on_event: &dyn EventSink,
    request_id: &str,
    contract_version: u32,
    mode: AiExecutionMode,
    sequence: u32,
    result: AiExecutionResult,
) -> Result<(), DirectAiError> {
    emit_event(
        on_event,
        AiStreamEvent::Result {
            request_id: request_id.to_string(),
            contract_version,
            mode,
            sequence,
            result,
        },
    )
}

/// HTTP chunk 不保证落在字符边界，只保留尚未完整的 UTF-8 尾部（最多 3 字节）。
///
/// `pub(crate)`：hosted 生成通路（cloud.rs）同样按 SSE over HTTP 消费文本帧，
/// 同一份解码器保持两条通路对截断多字节字符的行为一致。
#[derive(Default)]
pub(crate) struct Utf8StreamDecoder {
    pending: Vec<u8>,
}

impl Utf8StreamDecoder {
    pub(crate) fn push(&mut self, chunk: &[u8]) -> Result<String, DirectAiError> {
        let bytes = if self.pending.is_empty() {
            std::borrow::Cow::Borrowed(chunk)
        } else {
            let mut bytes = std::mem::take(&mut self.pending);
            bytes.extend_from_slice(chunk);
            std::borrow::Cow::Owned(bytes)
        };
        match std::str::from_utf8(&bytes) {
            Ok(text) => Ok(text.to_owned()),
            Err(error) if error.error_len().is_none() => {
                let valid = error.valid_up_to();
                self.pending = bytes[valid..].to_vec();
                Ok(std::str::from_utf8(&bytes[..valid])
                    .expect("validated UTF-8 prefix")
                    .to_owned())
            }
            Err(_) => Err(DirectAiError::new(
                DirectAiErrorCode::StreamProtocol,
                "upstream stream contains invalid UTF-8",
            )),
        }
    }

    pub(crate) fn finish(&self) -> Result<(), DirectAiError> {
        if self.pending.is_empty() {
            Ok(())
        } else {
            Err(DirectAiError::new(
                DirectAiErrorCode::StreamProtocol,
                "upstream stream ended with incomplete UTF-8",
            ))
        }
    }
}

/// 把上游 SSE 帧折叠成事件序列，并通过 Channel 投递。
///
/// 保证：
///
/// - 首个事件恒为 `started`，`sequence` 连续；
/// - 终态**恰好一次**（正常结束、上游报错、取消、超时都收敛到同一个 result 事件）；
/// - 取消会真正 drop 上游 body。
pub async fn run_stream(
    upstream: reqwest::Response,
    request: &AiExecutionRequest,
    resolved_model_id: &str,
    token: CancellationToken,
    on_event: &dyn EventSink,
) -> Result<(), DirectAiError> {
    run_stream_with_protocol(
        upstream,
        request,
        resolved_model_id,
        token,
        on_event,
        StreamProtocol::Chat,
    )
    .await
}

async fn run_stream_with_protocol(
    upstream: reqwest::Response,
    request: &AiExecutionRequest,
    resolved_model_id: &str,
    token: CancellationToken,
    on_event: &dyn EventSink,
    protocol: StreamProtocol,
) -> Result<(), DirectAiError> {
    let request_id = request.request_id.clone();
    let contract_version = request.contract_version;
    let mode = request.mode;

    // `started` is emitted by `stream_direct_ai` immediately after registering the
    // cancellation token, before request preparation or network dispatch.
    let mut sequence: u32 = 1;

    let mut parser = if request.request_kind == Some(AiRequestKind::Arena)
        || matches!(protocol, StreamProtocol::Anthropic | StreamProtocol::Google)
    {
        // Opaque thinking is encrypted content, not a tiny signature. Permit a
        // bounded complete value plus JSON escaping; the reducer limits decoded
        // content/opaque separately, and raw wire remains cumulatively bounded.
        SseFrameParser::with_max_bytes(ARENA_MAX_WIRE_BYTES)
    } else {
        SseFrameParser::new()
    };
    if protocol != StreamProtocol::Chat {
        parser = parser.with_typed_events();
    }
    let mut decoder = Utf8StreamDecoder::default();
    let mut state = UpstreamStreamState {
        protocol: match protocol {
            StreamProtocol::Chat => StreamProtocolState::Chat,
            StreamProtocol::Responses => {
                StreamProtocolState::Responses(ResponsesStreamState::default())
            }
            StreamProtocol::Anthropic => {
                StreamProtocolState::Anthropic(AnthropicStreamState::default())
            }
            StreamProtocol::Google => StreamProtocolState::Google(GoogleStreamState::default()),
        },
        text: String::new(),
        reasoning: String::new(),
        pending_text: String::new(),
        pending_reasoning: String::new(),
        usage: None,
        finish_reason: AiExecutionFinishReason::Other,
    };
    let mut saw_done = false;
    // 定时器必须独立于 chunk 到达：否则上游一旦停顿（例如本地模型首 token 很慢），
    // 已经缓冲的正文会一直留在缓冲区里，用户看不到任何输出。
    let mut flush_tick = tokio::time::interval(DELTA_FLUSH_INTERVAL);
    flush_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    let flush = |pending_text: &mut String,
                 pending_reasoning: &mut String,
                 sequence: &mut u32|
     -> Result<(), DirectAiError> {
        if !pending_reasoning.is_empty() {
            let delta = std::mem::take(pending_reasoning);
            for chunk in bounded_delta_chunks(&delta) {
                on_event
                    .send(AiStreamEvent::ReasoningDelta {
                        request_id: request_id.clone(),
                        contract_version,
                        mode,
                        sequence: *sequence,
                        delta: chunk.to_owned(),
                    })
                    .map_err(|_| {
                        DirectAiError::new(
                            DirectAiErrorCode::Cancelled,
                            "the event channel was closed",
                        )
                    })?;
                *sequence += 1;
            }
        }
        if !pending_text.is_empty() {
            let delta = std::mem::take(pending_text);
            for chunk in bounded_delta_chunks(&delta) {
                on_event
                    .send(AiStreamEvent::TextDelta {
                        request_id: request_id.clone(),
                        contract_version,
                        mode,
                        sequence: *sequence,
                        delta: chunk.to_owned(),
                    })
                    .map_err(|_| {
                        DirectAiError::new(
                            DirectAiErrorCode::Cancelled,
                            "the event channel was closed",
                        )
                    })?;
                *sequence += 1;
            }
        }
        Ok(())
    };

    let mut stream = upstream.bytes_stream();
    let mut failure: Option<DirectAiError> = None;
    let mut wire_bytes = 0_usize;

    loop {
        let chunk = tokio::select! {
            biased;
            _ = token.cancelled() => {
                failure = Some(DirectAiError::new(DirectAiErrorCode::Cancelled, "cancelled by the client"));
                break;
            }
            _ = flush_tick.tick() => {
                if let Err(error) = flush(&mut state.pending_text, &mut state.pending_reasoning, &mut sequence) {
                    failure = Some(error);
                    break;
                }
                continue;
            }
            chunk = stream.next() => chunk,
        };

        let Some(chunk) = chunk else { break };
        let chunk = match chunk {
            Ok(chunk) => chunk,
            Err(_) => {
                failure = Some(DirectAiError::new(
                    DirectAiErrorCode::UpstreamUnavailable,
                    "upstream stream failed",
                ));
                break;
            }
        };

        if matches!(protocol, StreamProtocol::Anthropic | StreamProtocol::Google) {
            wire_bytes = wire_bytes.saturating_add(chunk.len());
            if wire_bytes > ARENA_MAX_WIRE_BYTES {
                failure = Some(DirectAiError {
                    code: DirectAiErrorCode::StreamProtocol,
                    message: "provider stream exceeded the fixed wire budget".into(),
                    contract_code: Some("output-too-large".into()),
                });
                break;
            }
        }
        let text_chunk = match decoder.push(&chunk) {
            Ok(value) => value,
            Err(error) => {
                failure = Some(error);
                break;
            }
        };

        let parsed = match parser.push(&text_chunk) {
            Ok(frames) => frames,
            Err(error) => {
                failure = Some(DirectAiError::new(
                    DirectAiErrorCode::StreamProtocol,
                    format!("upstream stream exceeded parser limits: {error}"),
                ));
                break;
            }
        };

        for frame in parsed {
            if let Err(error) = state.consume_frame(frame, request, &mut sequence, on_event) {
                failure = Some(error);
                break;
            }
            // Once Messages accepts its terminal marker, framed late events
            // cannot change the result based on the HTTP chunk boundary.
            if protocol == StreamProtocol::Anthropic && state.protocol.is_completed(&parser) {
                break;
            }
        }
        saw_done = state.protocol.is_completed(&parser);

        if failure.is_some() {
            break;
        }

        // 达到阈值就立即冲刷，不等下一个 tick：长正文下阈值触发比定时更关键。
        let due = state.pending_text.chars().count() >= DELTA_FLUSH_CHARS
            || state.pending_reasoning.chars().count() >= DELTA_FLUSH_CHARS;
        if due {
            if let Err(error) = flush(
                &mut state.pending_text,
                &mut state.pending_reasoning,
                &mut sequence,
            ) {
                failure = Some(error);
                break;
            }
        }
        if saw_done {
            break;
        }
    }

    if failure.is_none() && !saw_done {
        failure = decoder.finish().err();
    }

    // 冲刷没有空行收尾的最后一帧，再收掉 body。
    // drop body 是"取消真正中止上游"的关键：只停止投递不算取消。
    let tail = if protocol == StreamProtocol::Anthropic && saw_done {
        Vec::new()
    } else {
        match parser.finish() {
            Ok(frames) => frames,
            Err(error) => {
                if failure.is_none() {
                    failure = Some(DirectAiError::new(
                        DirectAiErrorCode::StreamProtocol,
                        format!("upstream stream exceeded parser limits: {error}"),
                    ));
                }
                Vec::new()
            }
        }
    };
    if failure.is_none() {
        for frame in tail {
            if let Err(error) = state.consume_frame(frame, request, &mut sequence, on_event) {
                failure = Some(error);
                break;
            }
            // Once Messages accepts its terminal marker, framed late events
            // cannot change the result based on the HTTP chunk boundary.
            if protocol == StreamProtocol::Anthropic && state.protocol.is_completed(&parser) {
                break;
            }
        }
    }
    saw_done = saw_done || state.protocol.is_completed(&parser);
    if failure.is_none() {
        if let StreamProtocolState::Google(google) = &state.protocol {
            match google.finish() {
                Ok(()) => {
                    saw_done = true;
                    state.finish_reason = AiExecutionFinishReason::Stop;
                }
                Err(error) => {
                    failure = Some(error);
                }
            }
        }
    }
    drop(stream);
    // Cancellation wins even if it races with the terminal provider frame.
    if token.is_cancelled() {
        failure = Some(DirectAiError::new(
            DirectAiErrorCode::Cancelled,
            "cancelled by the client",
        ));
    }

    if failure.is_none() && saw_done && is_blank_output(&state.text) {
        let (code, message) = match state.finish_reason {
            AiExecutionFinishReason::ContentFilter => (
                "content-filtered",
                "upstream content filter ended the stream before text output",
            ),
            AiExecutionFinishReason::ToolCalls => (
                "invalid-response",
                "upstream requested unsupported tool calls without text output",
            ),
            AiExecutionFinishReason::Length => (
                "output-too-large",
                "upstream reached its token limit before text output",
            ),
            _ => (
                "invalid-response",
                "upstream stream completed without nonblank output",
            ),
        };
        failure = Some(DirectAiError {
            code: DirectAiErrorCode::StreamProtocol,
            message: message.to_string(),
            contract_code: Some(code.to_string()),
        });
    }

    if let Some(error) = failure {
        flush(
            &mut state.pending_text,
            &mut state.pending_reasoning,
            &mut sequence,
        )
        .ok();
        let terminal_code = if token.is_cancelled() {
            DirectAiErrorCode::Cancelled
        } else {
            error.code
        };
        let result = match terminal_code {
            DirectAiErrorCode::Cancelled => {
                AiExecutionResult::Cancelled(AiExecutionCancelledResult {
                    request_id: request_id.clone(),
                    contract_version,
                    mode,
                    reason: Some("aborted".to_string()),
                })
            }
            _ => AiExecutionResult::Failed(AiExecutionFailedResult {
                request_id: request_id.clone(),
                contract_version,
                mode,
                error: AiExecutionErrorPayload {
                    code: error
                        .contract_code
                        .unwrap_or_else(|| error_code_string(error.code).to_string()),
                    message: Some(error.message),
                    retryable: None,
                    retry_after_ms: None,
                },
            }),
        };
        return emit_terminal(
            on_event,
            &request_id,
            contract_version,
            mode,
            sequence,
            result,
        );
    }

    flush(
        &mut state.pending_text,
        &mut state.pending_reasoning,
        &mut sequence,
    )?;
    // A sink can synchronously cancel while the final pending text is flushed.
    // Recheck before publishing success, not just before flushing that text.
    if token.is_cancelled() {
        return emit_terminal(
            on_event,
            &request_id,
            contract_version,
            mode,
            sequence,
            AiExecutionResult::Cancelled(AiExecutionCancelledResult {
                request_id: request_id.clone(),
                contract_version,
                mode,
                reason: Some("aborted".into()),
            }),
        );
    }
    if !saw_done {
        // 上游没有 `[DONE]` 就断流：按"缺少终态"处理，而不是把半截正文当成功。
        let failed = AiExecutionResult::Failed(AiExecutionFailedResult {
            request_id: request_id.clone(),
            contract_version,
            mode,
            error: AiExecutionErrorPayload {
                code: if protocol != StreamProtocol::Chat {
                    "invalid-response"
                } else {
                    "internal-error"
                }
                .to_string(),
                message: Some("upstream stream ended without a terminal marker".to_string()),
                retryable: None,
                retry_after_ms: None,
            },
        });
        return emit_terminal(
            on_event,
            &request_id,
            contract_version,
            mode,
            sequence,
            failed,
        );
    }

    let completed = AiExecutionResult::Completed(AiExecutionCompletedResult {
        request_id: request_id.clone(),
        contract_version,
        mode,
        output: AiExecutionOutput {
            text: Some(state.text.clone()).filter(|value| !value.is_empty()),
            reasoning: Some(state.reasoning.clone()).filter(|value| !is_blank_output(value)),
        },
        finish_reason: state.finish_reason,
        resolved_model_id: Some(resolved_model_id.to_string()),
        usage: state.usage.clone(),
    });
    let exceeded = if request.request_kind == Some(AiRequestKind::Arena) {
        !arena_result_within_budget(&completed)
    } else {
        // Mirror the shared ordinary result envelope; do not emit known-invalid success.
        protocol == StreamProtocol::Google
            && serde_json::to_vec(&completed).map_or(true, |value| value.len() > 1_000_000)
    };
    let completed = if exceeded {
        AiExecutionResult::Failed(AiExecutionFailedResult {
            request_id: request_id.clone(),
            contract_version,
            mode,
            error: AiExecutionErrorPayload {
                code: "output-too-large".into(),
                message: Some("upstream output exceeded the fixed result budget".into()),
                retryable: None,
                retry_after_ms: None,
            },
        })
    } else {
        completed
    };
    emit_terminal(
        on_event,
        &request_id,
        contract_version,
        mode,
        sequence,
        completed,
    )
}

pub(crate) fn arena_result_within_budget(result: &AiExecutionResult) -> bool {
    let Ok(mut value) = serde_json::to_value(result) else {
        return false;
    };
    let wire_bytes = serde_json::to_vec(&value).map_or(usize::MAX, |v| v.len());
    if wire_bytes > ARENA_MAX_WIRE_BYTES {
        return false;
    }
    if let AiExecutionResult::Completed(result) = result {
        if result.output.text.as_ref().map_or(0, |s| s.len())
            + result.output.reasoning.as_ref().map_or(0, |s| s.len())
            > ARENA_OUTPUT_CONTENT_BYTES
        {
            return false;
        }
        value["output"] = serde_json::json!({});
    }
    serde_json::to_vec(&value).is_ok_and(|v| v.len() <= ARENA_WIRE_METADATA_BYTES)
}

pub fn error_code_string(code: DirectAiErrorCode) -> &'static str {
    match code {
        DirectAiErrorCode::ProfileNotFound => "invalid-request",
        DirectAiErrorCode::ProfileRejected => "invalid-request",
        DirectAiErrorCode::MissingSecret => "authentication-failed",
        DirectAiErrorCode::SecretStoreUnavailable => "service-unavailable",
        DirectAiErrorCode::UnsupportedRequest => "invalid-request",
        DirectAiErrorCode::UpstreamUnavailable => "service-unavailable",
        DirectAiErrorCode::UpstreamRejected => "permission-denied",
        DirectAiErrorCode::StreamProtocol => "invalid-response",
        DirectAiErrorCode::Cancelled => "cancelled",
        DirectAiErrorCode::Failed => "internal-error",
    }
}

fn emit_pre_stream_error_terminal(
    request: &AiExecutionRequest,
    error: DirectAiError,
    on_event: &dyn EventSink,
) -> Result<(), DirectAiError> {
    let result = match error.code {
        DirectAiErrorCode::Cancelled => AiExecutionResult::Cancelled(AiExecutionCancelledResult {
            request_id: request.request_id.clone(),
            contract_version: request.contract_version,
            mode: request.mode,
            reason: Some("aborted".to_string()),
        }),
        _ => AiExecutionResult::Failed(AiExecutionFailedResult {
            request_id: request.request_id.clone(),
            contract_version: request.contract_version,
            mode: request.mode,
            error: AiExecutionErrorPayload {
                code: error
                    .contract_code
                    .unwrap_or_else(|| error_code_string(error.code).to_string()),
                message: Some(error.message),
                retryable: None,
                retry_after_ms: None,
            },
        }),
    };
    emit_terminal(
        on_event,
        &request.request_id,
        request.contract_version,
        request.mode,
        1,
        result,
    )
}

/// 端到端入口：读 Profile、取 secret、发请求、跑流。
pub async fn stream_direct_ai(
    profile_id: &str,
    mut request: AiExecutionRequest,
    store: &LocalStore,
    secrets: &dyn SecretStore,
    registry: &RequestRegistry,
    on_event: &dyn EventSink,
) -> Result<(), DirectAiError> {
    if request.mode != AiExecutionMode::DirectLocal && request.mode != AiExecutionMode::DirectRemote
    {
        return Err(DirectAiError::new(
            DirectAiErrorCode::UnsupportedRequest,
            "Direct execution only accepts direct-local or direct-remote",
        ));
    }
    if request.messages.is_empty() || request.contract_version != 1 {
        return Err(DirectAiError::new(
            DirectAiErrorCode::UnsupportedRequest,
            "unsupported AI execution request",
        ));
    }

    let document = store
        .get(profile_id)
        .map_err(|error| DirectAiError::new(DirectAiErrorCode::Failed, error.message()))?
        .ok_or_else(|| {
            DirectAiError::new(
                DirectAiErrorCode::ProfileNotFound,
                "no such provider profile",
            )
        })?;

    let profile = crate::provider_profile::parse_stored_profile(&document).map_err(|error| {
        DirectAiError::new(
            DirectAiErrorCode::ProfileRejected,
            error.message().to_string(),
        )
    })?;

    // Legacy Profiles/overlay selections retain the historical 256-unit ceiling.
    // New UI choices use the shared 200-unit schema; native never truncates old choices.
    let model = request.model_id.as_deref().unwrap_or(&profile.model_id);
    request.model_id = Some(
        crate::provider_target::normalize_legacy_model_id(model).map_err(|_| {
            DirectAiError::new(
                DirectAiErrorCode::UnsupportedRequest,
                "invalid custom provider model ID",
            )
        })?,
    );
    stream_resolved_direct_ai(
        profile,
        request,
        secrets,
        registry,
        on_event,
        CredentialPurpose::Custom,
    )
    .await
}

fn apply_preset_request_policy(
    preset: &crate::provider_target::TrustedProviderPreset,
    model_id: &str,
    request: &mut AiExecutionRequest,
) -> Result<(), DirectAiError> {
    // This policy is called only after trusted Preset resolution, never for a custom Profile.
    if preset.structured_output.as_deref() == Some("text-json")
        && request.response_format.as_deref() == Some("json")
    {
        return Err(DirectAiError::new(
            DirectAiErrorCode::UnsupportedRequest,
            "provider requires prompt JSON with local schema validation, not JSON response format",
        ));
    }
    if preset.omits_temperature(model_id) {
        request.temperature = None;
    }
    Ok(())
}

/// Additive target-based entry. Legacy Profile requests keep their existing identity and limits.
pub async fn stream_target_ai(
    target: crate::provider_target::ProviderTarget,
    mut request: AiExecutionRequest,
    store: &LocalStore,
    secrets: &dyn SecretStore,
    registry: &RequestRegistry,
    on_event: &dyn EventSink,
) -> Result<(), DirectAiError> {
    use crate::provider_target::{resolve_direct_preset, resolve_hosted_preset, ProviderTarget};
    match target {
        ProviderTarget::Custom { profile_id } => {
            stream_direct_ai(&profile_id, request, store, secrets, registry, on_event).await
        }
        ProviderTarget::System {} => Err(DirectAiError::new(
            DirectAiErrorCode::UnsupportedRequest,
            "system target requires server execution",
        )),
        ProviderTarget::ChatgptPlan { .. } => Err(DirectAiError::new(
            DirectAiErrorCode::UnsupportedRequest,
            "ChatGPT plan target requires a local authorized session",
        )),
        ProviderTarget::Preset { provider_id } => {
            if !matches!(
                request.mode,
                AiExecutionMode::DirectLocal | AiExecutionMode::DirectRemote
            ) || request.messages.is_empty()
                || request.contract_version != 1
            {
                return Err(DirectAiError::new(
                    DirectAiErrorCode::UnsupportedRequest,
                    "unsupported AI execution request",
                ));
            }
            let profile =
                resolve_direct_preset(&provider_id, request.model_id.as_deref().unwrap_or(""))
                    .map_err(|error| {
                        DirectAiError::new(DirectAiErrorCode::ProfileRejected, error.message())
                    })?;
            let preset =
                resolve_hosted_preset(&provider_id, &profile.model_id).map_err(|error| {
                    DirectAiError::new(DirectAiErrorCode::ProfileRejected, error.message())
                })?;
            apply_preset_request_policy(&preset, &profile.model_id, &mut request)?;
            request.model_id = Some(profile.model_id.clone());
            stream_resolved_direct_ai(
                profile,
                request,
                secrets,
                registry,
                on_event,
                CredentialPurpose::TrustedPreset { provider_id },
            )
            .await
        }
    }
}

pub(crate) fn chatgpt_plan_body(
    request: &AiExecutionRequest,
    model: &str,
    levels: &[String],
) -> Result<serde_json::Value, DirectAiError> {
    let mut body = serde_json::json!({
        "model": model,
        "store": false,
        "stream": true,
        "input": request.messages.iter().map(|message| serde_json::json!({
            "role": if message.role == "system" { "developer" } else { message.role.as_str() },
            "content": message.content,
        })).collect::<Vec<_>>(),
    });
    if let Some(setting @ (ThinkingOverride::Enabled { .. } | ThinkingOverride::Disabled {})) =
        request.thinking
    {
        let effort = setting.effort(None)?;
        if !levels.iter().any(|allowed| allowed == effort) {
            return Err(unsupported_thinking());
        }
        body["reasoning"] = serde_json::json!({ "effort": effort });
    }
    Ok(body)
}

fn chatgpt_plan_error(failure: crate::siwc::Error) -> DirectAiError {
    use crate::siwc::ErrorCode;
    let contract_code = match failure.code {
        ErrorCode::ReauthorizationRequired | ErrorCode::InvalidIdentity => "authentication-failed",
        ErrorCode::Ineligible | ErrorCode::ConsentRequired => "permission-denied",
        ErrorCode::RateLimited => "rate-limited",
        ErrorCode::ModelUnavailable => "invalid-request",
        ErrorCode::Unavailable => "service-unavailable",
        _ => "invalid-response",
    };
    DirectAiError {
        code: DirectAiErrorCode::UpstreamRejected,
        message: failure.message.to_owned(),
        contract_code: Some(contract_code.to_owned()),
    }
}

pub(crate) async fn stream_chatgpt_plan_ai(
    connection_id: &str,
    request: AiExecutionRequest,
    chatgpt: &crate::siwc::State,
    registry: &RequestRegistry,
    on_event: &dyn EventSink,
) -> Result<(), DirectAiError> {
    let invalid = || {
        DirectAiError::new(
            DirectAiErrorCode::UnsupportedRequest,
            "invalid local ChatGPT plan request",
        )
    };
    if request.mode != AiExecutionMode::DirectRemote
        || request.contract_version != 1
        || request.messages.is_empty()
        || request
            .response_format
            .as_deref()
            .is_some_and(|format| format != "text")
        || request
            .messages
            .iter()
            .any(|message| !matches!(message.role.as_str(), "system" | "user" | "assistant"))
        || connection_id.len() != 32
        || !connection_id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(invalid());
    }
    let model = request.model_id.as_deref().ok_or_else(invalid)?;
    let model = crate::provider_target::normalize_model_id(model).map_err(|_| invalid())?;
    validate_request_resources(&request)?;
    let token = registry.register(&request.request_id)?;
    let result = async {
        emit_event(on_event, AiStreamEvent::Started {
            request_id: request.request_id.clone(), contract_version: request.contract_version,
            mode: request.mode, sequence: 0,
        })?;
        let cancelled = || DirectAiError::new(DirectAiErrorCode::Cancelled, "cancelled before dispatch");
        if token.is_cancelled() { return emit_pre_stream_error_terminal(&request, cancelled(), on_event); }
        // Rotation must finish its atomic write even when the generation waiting for it is cancelled.
        let lease = chatgpt.lease(connection_id, &model).await;
        if token.is_cancelled() { return emit_pre_stream_error_terminal(&request, cancelled(), on_event); }
        let lease = match lease {
            Ok(value) => value,
            Err(failure) => return emit_pre_stream_error_terminal(&request, chatgpt_plan_error(failure), on_event),
        };
        let execute = async {
            let body = match chatgpt_plan_body(&request, &model, &lease.reasoning_levels) {
                Ok(value) => value,
                Err(failure) => return emit_pre_stream_error_terminal(&request, failure, on_event),
            };
            let client = match build_http_client(0) {
                Ok(value) => value,
                Err(failure) => return emit_pre_stream_error_terminal(&request, failure, on_event),
            };
            let upstream = tokio::select! {
                biased;
                _ = token.cancelled() => return emit_pre_stream_error_terminal(&request, cancelled(), on_event),
                result = client.post(crate::siwc::RESPONSES).bearer_auth(lease.token.as_str())
                    .json(&body).send() => result,
            };
            let upstream = match upstream {
                Ok(value) => value,
                Err(_) => return emit_pre_stream_error_terminal(&request, chatgpt_plan_error(crate::siwc::error(crate::siwc::ErrorCode::Unavailable)), on_event),
            };
            if !upstream.status().is_success() {
                use crate::siwc::ErrorCode;
                let code = match upstream.status().as_u16() {
                    401 => ErrorCode::ReauthorizationRequired,
                    403 => ErrorCode::Ineligible,
                    429 => ErrorCode::RateLimited,
                    500..=599 => ErrorCode::Unavailable,
                    _ => ErrorCode::InvalidResponse,
                };
                return emit_pre_stream_error_terminal(&request, chatgpt_plan_error(crate::siwc::error(code)), on_event);
            }
            run_stream_with_protocol(upstream, &request, &model, token.clone(), on_event, StreamProtocol::Responses).await
        };
        tokio::pin!(execute);
        tokio::select! {
            biased;
            _ = lease.cancelled.cancelled() => { token.cancel(); execute.await },
            result = &mut execute => result,
        }
    }.await;
    registry.finish(&request.request_id);
    result
}

#[cfg(test)]
#[test]
fn chatgpt_plan_uses_stateless_responses_and_omits_api_key_only_parameters() {
    let request = serde_json::from_value(serde_json::json!({
        "requestId":"chatgpt-wire", "contractVersion":1, "mode":"direct-remote",
        "modelId":"plan-model", "maxOutputTokens":400, "temperature":0.7, "responseFormat":"text",
        "messages":[{"role":"system","content":"规则"},{"role":"user","content":"你好"},
            {"role":"assistant","content":"已有故事"},{"role":"user","content":"继续"}]
    }))
    .unwrap();
    assert_eq!(
        chatgpt_plan_body(&request, "plan-model", &[]).unwrap(),
        serde_json::json!({
            "model":"plan-model", "stream":true, "store":false,
            "input":[{"role":"developer","content":"规则"},{"role":"user","content":"你好"},
                {"role":"assistant","content":"已有故事"},{"role":"user","content":"继续"}]
        })
    );
}

async fn stream_resolved_direct_ai(
    profile: DirectProviderExecutionProfile,
    request: AiExecutionRequest,
    secrets: &dyn SecretStore,
    registry: &RequestRegistry,
    on_event: &dyn EventSink,
    purpose: CredentialPurpose,
) -> Result<(), DirectAiError> {
    validate_request_resources(&request)?;
    let token = registry.register(&request.request_id)?;
    if let Err(error) = emit_event(
        on_event,
        AiStreamEvent::Started {
            request_id: request.request_id.clone(),
            contract_version: request.contract_version,
            mode: request.mode,
            sequence: 0,
        },
    ) {
        registry.finish(&request.request_id);
        return Err(error);
    }

    let result =
        stream_direct_ai_inner(&profile, &request, secrets, token, on_event, &purpose).await;
    registry.finish(&request.request_id);
    result
}

async fn stream_direct_ai_inner(
    profile: &DirectProviderExecutionProfile,
    request: &AiExecutionRequest,
    secrets: &dyn SecretStore,
    token: CancellationToken,
    on_event: &dyn EventSink,
    purpose: &CredentialPurpose,
) -> Result<(), DirectAiError> {
    let client = match build_http_client(profile.max_redirects()) {
        Ok(client) => client,
        Err(error) => return emit_pre_stream_error_terminal(request, error, on_event),
    };
    let resolved_model_id = request.model_id.as_deref().unwrap_or(&profile.model_id);
    let endpoint = match build_endpoint(profile, resolved_model_id) {
        Ok(endpoint) => endpoint,
        Err(error) => return emit_pre_stream_error_terminal(request, error, on_event),
    };
    let body = match build_direct_request_body(profile, request, purpose) {
        Ok(body) => body,
        Err(error) => return emit_pre_stream_error_terminal(request, error, on_event),
    };
    let headers = match build_headers_for_purpose(profile, secrets, purpose) {
        Ok(headers) => headers,
        Err(error) => return emit_pre_stream_error_terminal(request, error, on_event),
    };

    let upstream = tokio::select! {
        biased;
        _ = token.cancelled() => {
            return emit_pre_stream_error_terminal(
                request,
                DirectAiError::new(DirectAiErrorCode::Cancelled, "cancelled before dispatch"),
                on_event,
            );
        }
        result = client.post(endpoint).headers(headers).json(&body).send() => result,
    };

    let upstream = match upstream {
        Ok(response) => response,
        Err(_) => {
            return emit_pre_stream_error_terminal(
                request,
                DirectAiError::new(
                    DirectAiErrorCode::UpstreamUnavailable,
                    // 传输错误可能携带包含凭据数据的上游重定向 URL。
                    "无法连接供应商，请检查网络及连接地址后重试。",
                ),
                on_event,
            );
        }
    };

    if !upstream.status().is_success() {
        // 不回显上游响应体：它可能包含供应商侧的内部标识，且对用户排障无帮助。
        let status = upstream.status();
        let (message, contract_code) = match status.as_u16() {
            401 => (
                "供应商返回 HTTP 401，请确认所选连接的 API Key 有效。".to_owned(),
                Some("authentication-failed".to_owned()),
            ),
            403 => (
                "供应商返回 HTTP 403，请核对 Key 的权限和模型访问资格。".to_owned(),
                Some("permission-denied".to_owned()),
            ),
            other => (
                format!("provider endpoint returned HTTP {other}"),
                match (other, profile.adapter) {
                    (400, ProviderAdapter::Anthropic | ProviderAdapter::Google) => {
                        Some("invalid-request".into())
                    }
                    (413, ProviderAdapter::Anthropic | ProviderAdapter::Google) => {
                        Some("output-too-large".into())
                    }
                    (
                        429,
                        ProviderAdapter::OpenaiResponses
                        | ProviderAdapter::Anthropic
                        | ProviderAdapter::Google,
                    ) => Some("rate-limited".into()),
                    _ => None,
                },
            ),
        };
        return emit_pre_stream_error_terminal(
            request,
            DirectAiError {
                code: map_http_status(status),
                message,
                contract_code,
            },
            on_event,
        );
    }

    if matches!(
        profile.adapter,
        ProviderAdapter::Anthropic | ProviderAdapter::Google
    ) && !upstream
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .split(';')
                .next()
                .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("text/event-stream"))
        })
    {
        return emit_pre_stream_error_terminal(
            request,
            DirectAiError::new(
                DirectAiErrorCode::StreamProtocol,
                "provider endpoint did not return an event stream",
            ),
            on_event,
        );
    }
    let protocol = match profile.adapter {
        ProviderAdapter::OpenaiResponses => StreamProtocol::Responses,
        ProviderAdapter::Anthropic => StreamProtocol::Anthropic,
        ProviderAdapter::Google => StreamProtocol::Google,
        _ => StreamProtocol::Chat,
    };
    if protocol == StreamProtocol::Chat {
        run_stream(upstream, request, resolved_model_id, token, on_event).await
    } else {
        run_stream_with_protocol(
            upstream,
            request,
            resolved_model_id,
            token,
            on_event,
            protocol,
        )
        .await
    }
}

#[cfg(test)]
mod utf8_tests {
    use super::{DirectAiErrorCode, Utf8StreamDecoder};
    use crate::sse::{SseFrame, SseFrameParser};

    #[test]
    fn decodes_unicode_sse_at_every_byte_boundary() {
        let payload = "魔法少女・かなé🪄";
        let wire = format!("data: {payload}\r\n\r\ndata: [DONE]\r\n\r\n");
        for split in 0..=wire.len() {
            let mut decoder = Utf8StreamDecoder::default();
            let mut parser = SseFrameParser::new();
            let mut frames = Vec::new();
            for bytes in [&wire.as_bytes()[..split], &wire.as_bytes()[split..]] {
                frames.extend(
                    parser
                        .push(&decoder.push(bytes).expect("valid UTF-8 stream"))
                        .expect("within SSE limits"),
                );
                assert!(decoder.pending.len() <= 3);
            }
            decoder.finish().expect("complete UTF-8 stream");
            frames.extend(parser.finish().expect("within SSE limits"));
            assert_eq!(frames, vec![SseFrame::Data(payload.to_string())]);
            assert!(parser.is_done());
        }
    }

    #[test]
    fn decodes_one_byte_chunks_without_replacement_characters() {
        let source = "魔法少女・かなé🪄";
        let mut decoder = Utf8StreamDecoder::default();
        let mut decoded = String::new();
        for byte in source.as_bytes() {
            decoded.push_str(&decoder.push(&[*byte]).expect("valid byte sequence"));
            assert!(decoder.pending.len() <= 3);
        }
        decoder.finish().expect("complete UTF-8 stream");
        assert_eq!(decoded, source);
    }

    #[test]
    fn rejects_invalid_utf8_instead_of_replacing_it() {
        for bytes in [vec![0xff], vec![0xc0, 0xaf], vec![0xed, 0xa0, 0x80]] {
            let error = Utf8StreamDecoder::default().push(&bytes).unwrap_err();
            assert_eq!(error.code, DirectAiErrorCode::StreamProtocol);
        }
        let mut decoder = Utf8StreamDecoder::default();
        assert_eq!(decoder.push(&[0xe9]).unwrap(), "");
        assert_eq!(
            decoder.push(b"x").unwrap_err().code,
            DirectAiErrorCode::StreamProtocol
        );
    }

    #[test]
    fn rejects_incomplete_unicode_at_eof() {
        for character in ["é", "魔", "🪄"] {
            for split in 1..character.len() {
                let mut decoder = Utf8StreamDecoder::default();
                assert_eq!(decoder.push(&character.as_bytes()[..split]).unwrap(), "");
                assert_eq!(
                    decoder.finish().unwrap_err().code,
                    DirectAiErrorCode::StreamProtocol
                );
            }
        }
    }
}

#[cfg(test)]
mod credential_snapshot_tests {
    use super::build_headers;
    use crate::provider_profile::{DirectProviderExecutionProfile, ProviderAdapter};
    use crate::secret::{SecretStore, SecretStoreError};
    use std::collections::BTreeMap;
    use std::sync::Mutex;

    /// 最小可控凭据存储：resolve 与 delete 之间可人为交错。
    #[derive(Default)]
    struct InterleavableSecrets {
        values: Mutex<BTreeMap<String, String>>,
    }

    impl SecretStore for InterleavableSecrets {
        fn set(&self, secret_ref: &str, value: &str) -> Result<(), SecretStoreError> {
            self.values
                .lock()
                .map_err(|_| SecretStoreError::failure_for_test())?
                .insert(secret_ref.to_string(), value.to_string());
            Ok(())
        }
        fn exists(&self, secret_ref: &str) -> Result<bool, SecretStoreError> {
            Ok(self
                .values
                .lock()
                .map_err(|_| SecretStoreError::failure_for_test())?
                .contains_key(secret_ref))
        }
        fn delete(&self, secret_ref: &str) -> Result<(), SecretStoreError> {
            self.values
                .lock()
                .map_err(|_| SecretStoreError::failure_for_test())?
                .remove(secret_ref);
            Ok(())
        }
        fn resolve(&self, secret_ref: &str) -> Result<Option<String>, SecretStoreError> {
            Ok(self
                .values
                .lock()
                .map_err(|_| SecretStoreError::failure_for_test())?
                .get(secret_ref)
                .cloned())
        }
    }

    fn execution_profile() -> DirectProviderExecutionProfile {
        DirectProviderExecutionProfile {
            id: "p1".to_string(),
            name: "Loopback".to_string(),
            adapter: ProviderAdapter::OpenaiCompatible,
            base_url: "http://127.0.0.1:11434/v1".to_string(),
            model_id: "test-model".to_string(),
            api_key_ref: Some("provider:p1:api-key".to_string()),
            secret_header_refs: None,
            public_headers: None,
            transport: None,
        }
    }

    #[test]
    fn preset_key_rotation_or_deletion_does_not_change_prepared_headers() {
        let secrets = InterleavableSecrets::default();
        let profile =
            crate::provider_target::resolve_direct_preset("deepseek", "deepseek-chat").unwrap();
        let reference = profile.api_key_ref.as_deref().unwrap();
        secrets.set(reference, "test-old").unwrap();
        let headers = super::build_headers_for_purpose(
            &profile,
            &secrets,
            &crate::provider_target::CredentialPurpose::TrustedPreset {
                provider_id: "deepseek".into(),
            },
        )
        .unwrap();
        secrets.set(reference, "test-new").unwrap();
        assert_eq!(
            headers.get(reqwest::header::AUTHORIZATION).unwrap(),
            "Bearer test-old"
        );
        assert_eq!(
            super::build_headers_for_purpose(
                &profile,
                &secrets,
                &crate::provider_target::CredentialPurpose::TrustedPreset {
                    provider_id: "deepseek".into()
                }
            )
            .unwrap()
            .get(reqwest::header::AUTHORIZATION)
            .unwrap(),
            "Bearer test-new"
        );
        secrets.delete(reference).unwrap();
        assert_eq!(
            headers.get(reqwest::header::AUTHORIZATION).unwrap(),
            "Bearer test-old"
        );
        assert!(super::build_headers_for_purpose(
            &profile,
            &secrets,
            &crate::provider_target::CredentialPurpose::TrustedPreset {
                provider_id: "deepseek".into()
            }
        )
        .is_err());
    }

    /// DESK-AIP-007.3 / D5.1-AIP-r1 P2：header 构造把 resolve 的明文快照进
    /// `HeaderMap` 后再发出请求——构造返回点之后发生的凭据删除/轮换不得
    /// 让在途请求丢失或换用其他 Key。Profile 读取与 secret resolve 之间的
    /// 交错窗口按序覆盖：
    /// - resolve 之前删除 → `MissingSecret` fail-closed（不拿错 Key 出站）；
    /// - resolve 之后、send 之前删除 → header 仍携带旧值快照。
    #[test]
    fn resolved_secret_is_snapshotted_into_headers_before_dispatch() {
        let secrets = InterleavableSecrets::default();
        secrets
            .set("provider:p1:api-key", "sk-old")
            .expect("seed secret");

        let headers = build_headers(&execution_profile(), &secrets).expect("headers resolve");

        // 凭据在 resolve 之后、send 之前被轮换删除：已准备的 header 不受影响的证据。
        secrets
            .delete("provider:p1:api-key")
            .expect("rotate secret away");
        assert_eq!(
            headers
                .get(reqwest::header::AUTHORIZATION)
                .expect("authorization header present"),
            "Bearer sk-old"
        );
        assert!(!secrets.exists("provider:p1:api-key").unwrap());
    }

    /// 交错另一侧：secret 在 resolve 之前被删除，请求必须 fail-closed，
    /// 不得静默回落无凭据请求或沿用陈旧 Key。
    #[test]
    fn deleting_secret_before_resolve_fails_closed() {
        let secrets = InterleavableSecrets::default();
        // 从未写入或先行删除同一 ref——两种情形都不得发出带凭据请求。
        let error = build_headers(&execution_profile(), &secrets).unwrap_err();
        assert_eq!(error.code, super::DirectAiErrorCode::MissingSecret);
    }
}

#[cfg(test)]
mod request_body_tests {
    use super::*;

    #[test]
    fn json_temperature_keeps_javascript_number_precision_without_protocol_guesses() {
        let request: AiExecutionRequest = serde_json::from_value(serde_json::json!({
            "requestId":"precise-temperature", "contractVersion":1, "mode":"direct-local",
            "messages":[{"role":"user","content":"hello"}], "temperature":0.65
        }))
        .unwrap();
        for adapter in [
            ProviderAdapter::OpenaiCompatible,
            ProviderAdapter::OpenaiResponses,
            ProviderAdapter::Google,
            ProviderAdapter::Anthropic,
        ] {
            let profile = DirectProviderExecutionProfile {
                id: "custom".into(),
                name: "custom".into(),
                adapter,
                base_url: "https://api.example.invalid/v1".into(),
                model_id: "gemini-custom".into(),
                api_key_ref: None,
                secret_header_refs: None,
                public_headers: None,
                transport: None,
            };
            let body = build_request_body(&profile, &request).unwrap();
            if adapter == ProviderAdapter::Anthropic {
                assert!(body.get("temperature").is_none());
            } else if adapter == ProviderAdapter::Google {
                assert_eq!(
                    body["generationConfig"]["temperature"],
                    serde_json::json!(0.65)
                );
            } else {
                assert_eq!(body["temperature"], serde_json::json!(0.65));
            }
        }
    }

    #[test]
    fn trusted_preset_omits_only_explicitly_unsupported_temperature() {
        for temperature in [0.8, 1.2] {
            for (provider, model, omitted) in [
                ("openrouter", "openai/gpt-6.2-astra", true),
                ("openrouter", "openai/gpt-6.2-sol", true),
                ("openrouter", "openai/gpt-6.1-terra", true),
                ("openrouter", "openai/gpt-6.1-sol", true),
                ("openrouter", "openai/gpt-6-luna", true),
                ("openrouter", "anthropic/claude-opus-5.5", true),
                ("openrouter", "anthropic/claude-fable-5.2", true),
                ("openrouter", "anthropic/claude-sonnet-5.5", true),
                ("openrouter", "anthropic/claude-haiku-5.5", true),
                ("openrouter", "openai/gpt-5.5", true),
                ("openrouter", "google/gemini-3.1-pro-preview", false),
                ("openrouter", "google/gemini-4-hydrogen", false),
                ("google-cloudflare", "gemini-4-hydrogen", true),
                ("openrouter", "custom-model", false),
                ("kourichat", "gpt-6.1-sol", false),
                ("kourichat", "gpt-6.2-sol", false),
                ("poe", "GPT-6.1-Sol", false),
            ] {
                let profile =
                    crate::provider_target::resolve_direct_preset(provider, model).unwrap();
                let preset =
                    crate::provider_target::resolve_hosted_preset(provider, model).unwrap();
                let mut request: AiExecutionRequest = serde_json::from_value(serde_json::json!({
                    "requestId": "temperature-policy-test", "contractVersion": 1, "mode": "direct-local",
                    "messages": [{"role": "user", "content": "Hello"}], "temperature": temperature
                })).unwrap();
                // Raw custom/Profile body construction keeps its prior semantics, even for the same ID.
                assert!(build_request_body(&profile, &request)
                    .unwrap()
                    .get("temperature")
                    .is_some());
                apply_preset_request_policy(&preset, &profile.model_id, &mut request).unwrap();
                assert_eq!(
                    build_request_body(&profile, &request)
                        .unwrap()
                        .get("temperature")
                        .is_none(),
                    omitted
                );
            }
        }
        let google =
            crate::provider_target::resolve_hosted_preset("google-cloudflare", "gemini-3.8-flash")
                .unwrap();
        assert!(google.omits_temperature("gemini-3.8-flash"));
        assert!(!google.omits_temperature("custom-model"));
    }

    #[test]
    fn existing_json_request_keeps_json_object_and_text_has_no_response_format() {
        let profile =
            crate::provider_target::resolve_direct_preset("deepseek", "plain-model").unwrap();
        let mut request: AiExecutionRequest = serde_json::from_value(serde_json::json!({
            "requestId": "body-policy-test", "contractVersion": 1, "mode": "direct-local",
            "messages": [{"role": "user", "content": "Return JSON"}], "responseFormat": "json"
        }))
        .unwrap();
        assert_eq!(
            build_request_body(&profile, &request).unwrap()["response_format"],
            serde_json::json!({"type": "json_object"})
        );
        request.response_format = Some("text".into());
        assert!(build_request_body(&profile, &request)
            .unwrap()
            .get("response_format")
            .is_none());
    }
}
