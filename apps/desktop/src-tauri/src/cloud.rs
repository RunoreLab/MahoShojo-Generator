//! Desktop ↔ 项目服务云通路（D5.0c，`SPEC-desktop-client-v1` DESK-090..094）。
//!
//! 冻结的边界：
//!
//! - Desktop 访问项目自有服务的**唯一**通路是本模块：固定 origin、固定路由、
//!   不跟随重定向，按固定目标注入会话 cookie 或服务端派生凭据。renderer 拿不到任意 URL / header 的
//!   请求能力，也拿不到凭据明文。
//! - 登录走 `desktop-auth-v1`：系统浏览器授权页 → loopback `127.0.0.1:<port>/callback`
//!   一次性回跳（PKCE S256 + state）→ `/api/auth/native/exchange` 建立会话。
//! - 账号会话凭据存 OS 凭据存储的 `account-session:*` 命名空间，与
//!   `provider-key:*` 完全隔离；不存在读取凭据的 IPC。
//! - `unreachable`（网络/服务不可用）**不会**删除本地凭据——它与"服务端明确拒绝
//!   会话"是两个不同状态，否则一次断网就等于登出。
//! - 兼容探测只发生在主动使用在线能力时，不阻塞离线启动；hosted 生成在
//!   dispatch 前由 native 强制过这道门禁，而不是靠调用方先自查（DESK-094）。

#[path = "cloud/battle_reports.rs"]
pub(crate) mod battle_reports;
#[path = "cloud/online_diagnostics.rs"]
mod online_diagnostics;
#[path = "cloud/public_ranking.rs"]
pub(crate) mod public_ranking;
#[path = "cloud/rpg.rs"]
mod rpg;
#[path = "cloud/strict_preflight.rs"]
pub(crate) mod strict_preflight;
#[path = "cloud/tavern_stream.rs"]
mod tavern_stream;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::hosted_preset::de_optional_non_null;
pub use crate::hosted_preset::HostedPresetConfig as CloudHostedPresetConfig;
use crate::secret::{SecretStore, SecretStoreError};
pub use online_diagnostics::{cloud_online_status, CloudOnlineStatus};

/// 项目服务的固定生产 origin。renderer 与本模块内任何命令都不能改写它。
const CLOUD_ORIGIN_PRODUCTION: &str = "https://mahoshojo.colanns.me";

/// 开发构建允许经编译期环境变量 `MAHOSHOJO_CLOUD_ORIGIN` 覆盖 origin（DESK-093）。
/// `option_env!` 在构建时把值固化进二进制，运行中设置同名变量不生效；
/// release 构建永远使用生产 origin。
///
/// `pub(crate)`：公告刷新的固定远端也是这个 origin——它同样不得由 renderer 改写。
pub(crate) fn cloud_origin() -> String {
    #[cfg(debug_assertions)]
    {
        if let Some(origin) = option_env!("MAHOSHOJO_CLOUD_ORIGIN") {
            let trimmed = origin.trim();
            if is_allowed_dev_origin(trimmed) {
                return trimmed.to_string();
            }
        }
    }
    CLOUD_ORIGIN_PRODUCTION.to_string()
}

/// 开发 origin 覆盖的安全边界：只允许 https 或 loopback http。
/// 防止开发期把凭据发到明文非 loopback 地址。
#[cfg(debug_assertions)]
fn is_allowed_dev_origin(origin: &str) -> bool {
    if let Ok(url) = url::Url::parse(origin) {
        if url.scheme() == "https" {
            return true;
        }
        if url.scheme() == "http" {
            let host = url.host_str().unwrap_or_default();
            return host == "127.0.0.1" || host == "localhost" || host == "::1";
        }
    }
    false
}

// 与 `packages/contracts/fixtures/desktop-cloud.json` 同源的路径/协议常量；
// 一致性由本文件的 fixture 测试断言，不允许单侧漂移（DESK-033 同款门禁）。
const AUTHORIZE_PATH: &str = "/auth/desktop";
const EXCHANGE_PATH: &str = "/api/auth/native/exchange";
const GET_SESSION_PATH: &str = "/api/auth/get-session";
const VERIFY_PATH: &str = "/api/auth/verify";
const SIGN_OUT_PATH: &str = "/api/auth/sign-out";
const ME_PROFILE_PATH: &str = "/api/me/profile";
const ME_PROFILE_AVATAR_PATH: &str = "/api/me/profile/avatar";
const DR_READINESS_PATH: &str = "/api/hosted/dr-readiness";
const HOSTED_GENERATE_DETAILS_STREAM_PATH: &str = "/api/generate-magical-girl-details-stream";
const HOSTED_ROUTE_DETAILS_STREAM: &str = "generate-magical-girl-details-stream";
const HOSTED_GENERATE_NAME_PATH: &str = "/api/generate-magical-girl";
const HOSTED_ROUTE_NAME: &str = "generate-magical-girl";
const HOSTED_GENERATE_RPG_PATH: &str = "/api/generate-rpg-blueprint";
const HOSTED_ROUTE_RPG: &str = "generate-rpg-blueprint";
const HOSTED_TAVERN_CONVERT_PATH: &str = "/api/tavern/convert";
const HOSTED_ROUTE_TAVERN: &str = "tavern-convert";
const HOSTED_TAVERN_CONVERT_STREAM_PATH: &str = "/api/tavern/convert-stream";
const HOSTED_ROUTE_TAVERN_STREAM: &str = "tavern-convert-stream";
const HOSTED_GENERATE_DETAILS_PATH: &str = "/api/generate-magical-girl-details";
const HOSTED_ROUTE_DETAILS: &str = "generate-magical-girl-details";
const HOSTED_GENERATE_CANSHOU_STREAM_PATH: &str = "/api/generate-canshou-stream";
const HOSTED_ROUTE_CANSHOU_STREAM: &str = "generate-canshou-stream";
const HOSTED_GENERATE_CANSHOU_PATH: &str = "/api/generate-canshou";
const HOSTED_ROUTE_CANSHOU: &str = "generate-canshou";
const HOSTED_GENERATE_FREE_STREAM_PATH: &str = "/api/generate-free-stream";
const HOSTED_ROUTE_FREE_STREAM: &str = "generate-free-stream";
const HOSTED_GENERATE_FREE_PATH: &str = "/api/generate-free";
const HOSTED_ROUTE_FREE: &str = "generate-free";
const HOSTED_GENERATE_SCENARIO_STREAM_PATH: &str = "/api/generate-scenario-stream";
const HOSTED_ROUTE_SCENARIO_STREAM: &str = "generate-scenario-stream";
const HOSTED_GENERATE_SCENARIO_PATH: &str = "/api/generate-scenario";
const HOSTED_ROUTE_SCENARIO: &str = "generate-scenario";
const HOSTED_GENERATE_CREATOR_STREAM_PATH: &str = "/api/creator/generate-stream";
const HOSTED_ROUTE_CREATOR_STREAM: &str = "generate-creator-stream";
const HOSTED_GENERATE_CREATOR_PATH: &str = "/api/creator/generate";
const HOSTED_ROUTE_CREATOR: &str = "generate-creator";
const HOSTED_GENERATE_SUBLIMATION_STREAM_PATH: &str = "/api/generate-sublimation-stream";
const HOSTED_ROUTE_SUBLIMATION_STREAM: &str = "generate-sublimation-stream";
const HOSTED_GENERATE_SUBLIMATION_PATH: &str = "/api/generate-sublimation";
const HOSTED_ROUTE_SUBLIMATION: &str = "generate-sublimation";

/// hosted 流式生成命令开放的 routeId 集合（renderer 传入，native 校验）。
const HOSTED_STREAM_ROUTES: &[&str] = &[
    HOSTED_ROUTE_DETAILS_STREAM,
    HOSTED_ROUTE_CANSHOU_STREAM,
    HOSTED_ROUTE_FREE_STREAM,
    HOSTED_ROUTE_SCENARIO_STREAM,
    HOSTED_ROUTE_CREATOR_STREAM,
    HOSTED_ROUTE_SUBLIMATION_STREAM,
    HOSTED_ROUTE_TAVERN_STREAM,
];
/// hosted 非流式 JSON 生成命令开放的 routeId 集合。
const HOSTED_JSON_ROUTES: &[&str] = &[
    HOSTED_ROUTE_NAME,
    HOSTED_ROUTE_DETAILS,
    HOSTED_ROUTE_CANSHOU,
    HOSTED_ROUTE_FREE,
    HOSTED_ROUTE_SCENARIO,
    HOSTED_ROUTE_CREATOR,
    HOSTED_ROUTE_SUBLIMATION,
    HOSTED_ROUTE_TAVERN,
    HOSTED_ROUTE_RPG,
];

/// routeId → 固定上游路径（仅流式生成；`?format=sse` 由调用方追加）。
fn hosted_stream_path(route_id: &str) -> Option<&'static str> {
    match route_id {
        HOSTED_ROUTE_TAVERN_STREAM => Some(HOSTED_TAVERN_CONVERT_STREAM_PATH),
        HOSTED_ROUTE_DETAILS_STREAM => Some(HOSTED_GENERATE_DETAILS_STREAM_PATH),
        HOSTED_ROUTE_CANSHOU_STREAM => Some(HOSTED_GENERATE_CANSHOU_STREAM_PATH),
        HOSTED_ROUTE_FREE_STREAM => Some(HOSTED_GENERATE_FREE_STREAM_PATH),
        HOSTED_ROUTE_SCENARIO_STREAM => Some(HOSTED_GENERATE_SCENARIO_STREAM_PATH),
        HOSTED_ROUTE_CREATOR_STREAM => Some(HOSTED_GENERATE_CREATOR_STREAM_PATH),
        HOSTED_ROUTE_SUBLIMATION_STREAM => Some(HOSTED_GENERATE_SUBLIMATION_STREAM_PATH),
        _ => None,
    }
}

/// routeId → 固定上游路径（非流式 JSON 生成）。
fn hosted_json_path(route_id: &str) -> Option<&'static str> {
    match route_id {
        HOSTED_ROUTE_NAME => Some(HOSTED_GENERATE_NAME_PATH),
        HOSTED_ROUTE_RPG => Some(HOSTED_GENERATE_RPG_PATH),
        HOSTED_ROUTE_TAVERN => Some(HOSTED_TAVERN_CONVERT_PATH),
        HOSTED_ROUTE_DETAILS => Some(HOSTED_GENERATE_DETAILS_PATH),
        HOSTED_ROUTE_CANSHOU => Some(HOSTED_GENERATE_CANSHOU_PATH),
        HOSTED_ROUTE_FREE => Some(HOSTED_GENERATE_FREE_PATH),
        HOSTED_ROUTE_SCENARIO => Some(HOSTED_GENERATE_SCENARIO_PATH),
        HOSTED_ROUTE_CREATOR => Some(HOSTED_GENERATE_CREATOR_PATH),
        HOSTED_ROUTE_SUBLIMATION => Some(HOSTED_GENERATE_SUBLIMATION_PATH),
        _ => None,
    }
}
const PROTOCOL_VERSION: &str = "desktop-auth-v1";
const LOOPBACK_CALLBACK_PATH: &str = "/callback";
const HOSTED_CONTRACT_VERSION: &str = "g25e1-v1";

/// 账号会话凭据的 keyring 引用。与 `provider-key:*` 命名空间完全隔离（DESK-092）。
const ACCOUNT_SESSION_REF: &str = "account-session:web-v1";
// Only serializes this process's account-session writers and conditional cleanup.
// The managed CloudState owns its epoch; independent stores must not share generations.
// This is not a cross-process/keyring CAS and is never held across network awaits.
static ACCOUNT_SESSION_GATE: Mutex<()> = Mutex::new(());

/// hosted 流允许转发的事件名（与 fixture `hostedGenerationEventNames` 同源）。
const HOSTED_EVENT_NAMES: &[&str] = &[
    "markdown",
    "reasoning",
    "reasoning_done",
    "telemetry",
    "done",
    "error",
];

/// 登录流程总时限。用户需要在浏览器里完成登录/授权，15 分钟是宽松上限。
const LOGIN_DEADLINE: Duration = Duration::from_secs(15 * 60);
/// 短请求（exchange / 状态 / 注销 / 探测）的总请求超时，兼作 client 连接超时。
/// 绝不能套用到 hosted SSE：reqwest 的 `timeout` 是从连接一直到 response
/// body 完成的总 deadline，长流会被强制截断；流的时限由服务端 idle/total
/// 上限与取消令牌负责。
const SHORT_REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// loopback 回调请求的最大读取量。合法请求只有一行 GET + 少量 header。
const CALLBACK_MAX_BYTES: usize = 16 * 1024;
/// 单次回调读取超时：防本地进程占着连接不发数据。
const CALLBACK_READ_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CloudErrorCode {
    NotAuthenticated,
    Forbidden,
    NotFound,
    ResponseTooLarge,
    FlowNotFound,
    FlowInProgress,
    Cancelled,
    CancelledBeforeDispatch,
    Timeout,
    StateMismatch,
    ProtocolMismatch,
    NetworkError,
    ServerUnavailable,
    InvalidResponse,
    StorageUnavailable,
    InvalidRequest,
    InternalError,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudError {
    pub code: CloudErrorCode,
    pub message: String,
}

impl CloudError {
    pub fn new(code: CloudErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn from_secret_store(error: &SecretStoreError) -> Self {
        Self::new(
            CloudErrorCode::StorageUnavailable,
            format!("操作系统凭据存储不可用：{}", error.message),
        )
    }

    fn network(context: &str, error: &reqwest::Error) -> Self {
        Self::new(
            CloudErrorCode::NetworkError,
            format!("{context} 网络请求失败：{error}"),
        )
    }

    fn invalid_response(context: &str) -> Self {
        Self::new(
            CloudErrorCode::InvalidResponse,
            format!("{context} 返回了无法识别的响应"),
        )
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudLoginBeginResponse {
    pub flow_id: String,
    pub authorize_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAccountSummary {
    pub user_id: u64,
    pub username: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "status",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum CloudLoginOutcome {
    SignedIn {
        account: CloudAccountSummary,
        session_expires_at: String,
    },
    Cancelled,
    Failed {
        code: CloudErrorCode,
        message: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "state",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum CloudSessionStatus {
    SignedOut,
    Active {
        account: CloudAccountSummary,
        #[serde(skip_serializing_if = "Option::is_none")]
        session_expires_at: Option<String>,
    },
    Expired,
    Unreachable,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSignOutResult {
    pub revoked: bool,
}

/* ── 存储在 keyring 里的会话记录 ───────────────────────────────────────── */

/// `ACCOUNT_SESSION_REF` 下的 JSON 载荷。credential（cookie）与展示元数据
/// 原子读写，避免"凭据还在但账号摘要丢失"的中间态。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSession {
    /// `name=value` 形式的完整会话 cookie 对（BA 签名值）。
    cookie: String,
    /// 托管生成发往 Hono 的账号凭据（`x-mahoshojo-activity-token`）。生产 Hono
    /// 固定 bearer 模式、不解析 BA cookie；该值由 `/api/auth/verify` 以本会话
    /// cookie 换取，TTL 与会话同阶。缺失字段的旧会话在首次使用时惰性补取。
    /// 与 cookie 同在 keyring，不出 native、不过 IPC。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    activity_token: Option<String>,
    /// Room Hono 的既有 Bearer 凭据；只存于同一系统凭据槽，不出 IPC。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    auth_key: Option<String>,
    session_expires_at: Option<String>,
    account: CloudAccountRecord,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudAccountRecord {
    user_id: u64,
    username: String,
    display_name: Option<String>,
}

impl From<&CloudAccountRecord> for CloudAccountSummary {
    fn from(record: &CloudAccountRecord) -> Self {
        Self {
            user_id: record.user_id,
            username: record.username.clone(),
            display_name: record.display_name.clone(),
        }
    }
}

fn account_session_gate() -> Result<std::sync::MutexGuard<'static, ()>, CloudError> {
    ACCOUNT_SESSION_GATE
        .lock()
        .map_err(|_| CloudError::new(CloudErrorCode::InternalError, "会话状态锁不可用"))
}

fn write_session_record(
    _guard: &std::sync::MutexGuard<'_, ()>,
    secrets: &dyn SecretStore,
    session: &StoredSession,
) -> Result<(), CloudError> {
    let value = serde_json::to_string(session)
        .map_err(|_| CloudError::new(CloudErrorCode::InternalError, "会话记录序列化失败"))?;
    secrets
        .set(ACCOUNT_SESSION_REF, &value)
        .map_err(|error| CloudError::from_secret_store(&error))
}

fn store_login_session(
    state: &CloudState,
    secrets: &dyn SecretStore,
    session: &StoredSession,
) -> Result<(), CloudError> {
    let guard = account_session_gate()?;
    write_session_record(&guard, secrets, session)?;
    // Publish the new record and generation together, including same-byte relogins.
    state.account_epoch.fetch_add(1, Ordering::SeqCst);
    state.revoke_room_leases();
    Ok(())
}

#[cfg(test)]
fn store_session(secrets: &dyn SecretStore, session: &StoredSession) -> Result<(), CloudError> {
    let guard = account_session_gate()?;
    write_session_record(&guard, secrets, session)
}

/// A stale automatic cleanup may only remove the record it actually observed.
/// The comparison and deletion share the same gate as every in-process writer.
fn clear_session_if_current(
    secrets: &dyn SecretStore,
    raw: &str,
    epoch: Option<(&CloudState, u64)>,
) -> Result<bool, CloudError> {
    let _guard = account_session_gate()?;
    if epoch.is_some_and(|(state, epoch)| state.account_epoch.load(Ordering::SeqCst) != epoch) {
        return Ok(false);
    }
    let current = secrets
        .resolve(ACCOUNT_SESSION_REF)
        .map_err(|error| CloudError::from_secret_store(&error))?;
    // 惰性回写 activityToken 会改动序列化字节：此时比较身份凭据而非字节本身。
    let same_identity = match current.as_deref() {
        Some(current) if current == raw => true,
        Some(current) => match (
            serde_json::from_str::<StoredSession>(current),
            serde_json::from_str::<StoredSession>(raw),
        ) {
            (Ok(current), Ok(observed)) => {
                current.cookie == observed.cookie
                    && current.account.user_id == observed.account.user_id
            }
            _ => false,
        },
        None => false,
    };
    if !same_identity {
        return Ok(false);
    }
    if let Some((state, _)) = epoch {
        // Matching expiry/corruption must stop idle Room sockets even if keyring
        // deletion itself fails. The IO failure is still reported honestly.
        state.revoke_room_leases();
    }
    secrets
        .delete(ACCOUNT_SESSION_REF)
        .map_err(|error| CloudError::from_secret_store(&error))?;
    Ok(true)
}

fn decode_session_record(
    secrets: &dyn SecretStore,
    raw: &str,
    clear_corrupt: bool,
    epoch: Option<(&CloudState, u64)>,
) -> Option<StoredSession> {
    match serde_json::from_str::<StoredSession>(raw) {
        Ok(session) => Some(session),
        // Preserve corrupt-record recovery, but never delete a later valid record.
        Err(_) => {
            if clear_corrupt {
                let _ = clear_session_if_current(secrets, raw, epoch);
            }
            None
        }
    }
}

fn load_session_record(
    secrets: &dyn SecretStore,
    clear_corrupt: bool,
) -> Result<Option<StoredSession>, CloudError> {
    let raw = secrets
        .resolve(ACCOUNT_SESSION_REF)
        .map_err(|error| CloudError::from_secret_store(&error))?;
    Ok(raw.and_then(|raw| decode_session_record(secrets, &raw, clear_corrupt, None)))
}

struct SessionSnapshot {
    session: StoredSession,
    raw: String,
    epoch: u64,
}

/// 派生凭据回填不是切号；调用方须同时比较账号 epoch。
fn same_session_identity(raw: Option<&str>, observed: &StoredSession) -> bool {
    raw.and_then(|raw| serde_json::from_str::<StoredSession>(raw).ok())
        .is_some_and(|current| {
            current.cookie == observed.cookie && current.account.user_id == observed.account.user_id
        })
}

impl SessionSnapshot {
    fn is_current(
        &self,
        state: &CloudState,
        secrets: &dyn SecretStore,
    ) -> Result<bool, CloudError> {
        let _guard = account_session_gate()?;
        let current = secrets
            .resolve(ACCOUNT_SESSION_REF)
            .map_err(|error| CloudError::from_secret_store(&error))?;
        Ok(state.account_epoch.load(Ordering::SeqCst) == self.epoch
            && same_session_identity(current.as_deref(), &self.session))
    }
}

/// 未验签的 expiresAt 只用于刷新提示，绝不作为身份或权限证明。
/// 真实有效性仍由 Hono 验签；不猜测签发端 TTL。
pub(crate) fn activity_token_needs_refresh(token: Option<&str>) -> bool {
    let Some(token) = token.filter(|token| token.len() <= 8 * 1024) else {
        return true;
    };
    let Some(payload) = URL_SAFE_NO_PAD
        .decode(token)
        .ok()
        .and_then(|raw| serde_json::from_slice::<serde_json::Value>(&raw).ok())
    else {
        return true;
    };
    if payload.get("v").and_then(serde_json::Value::as_u64) != Some(1)
        || !payload
            .get("userId")
            .and_then(serde_json::Value::as_u64)
            .is_some_and(|id| (1..=9_007_199_254_740_991).contains(&id))
        || !payload
            .get("signature")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|signature| !signature.trim().is_empty())
        || payload
            .get("issuedAt")
            .and_then(serde_json::Value::as_str)
            .and_then(|value| {
                time::OffsetDateTime::parse(value, &time::format_description::well_known::Rfc3339)
                    .ok()
            })
            .is_none()
    {
        return true;
    }
    let Some(expires) = payload
        .get("expiresAt")
        .and_then(serde_json::Value::as_str)
        .and_then(|value| {
            time::OffsetDateTime::parse(value, &time::format_description::well_known::Rfc3339).ok()
        })
    else {
        return true;
    };
    expires <= time::OffsetDateTime::now_utc()
}

fn load_session_snapshot(
    state: &CloudState,
    secrets: &dyn SecretStore,
) -> Result<Option<SessionSnapshot>, CloudError> {
    let (raw, epoch) = {
        let _guard = account_session_gate()?;
        let raw = secrets
            .resolve(ACCOUNT_SESSION_REF)
            .map_err(|error| CloudError::from_secret_store(&error))?;
        (raw, state.account_epoch.load(Ordering::SeqCst))
    };
    let Some(raw) = raw else { return Ok(None) };
    // Decoding/conditional corrupt cleanup runs after releasing the non-reentrant gate.
    Ok(
        decode_session_record(secrets, &raw, true, Some((state, epoch))).map(|session| {
            SessionSnapshot {
                session,
                raw,
                epoch,
            }
        }),
    )
}

#[cfg(test)]
fn load_session(secrets: &dyn SecretStore) -> Result<Option<StoredSession>, CloudError> {
    load_session_record(secrets, true)
}

fn load_session_for(
    state: &CloudState,
    secrets: &dyn SecretStore,
) -> Result<Option<StoredSession>, CloudError> {
    Ok(load_session_snapshot(state, secrets)?.map(|snapshot| snapshot.session))
}

/// Room-only private lease. Neither raw credentials nor this cancellation token cross IPC.
#[derive(Clone)]
pub(crate) struct RoomAccountLease {
    pub(crate) user_id: u64,
    pub(crate) epoch: u64,
    pub(crate) cancel: CancellationToken,
    raw: String,
    cookie: String,
}

impl RoomAccountLease {
    pub(crate) fn cookie(&self) -> &str {
        &self.cookie
    }

    pub(crate) fn is_current(
        &self,
        state: &CloudState,
        secrets: &dyn SecretStore,
    ) -> Result<bool, CloudError> {
        let _guard = account_session_gate()?;
        if self.cancel.is_cancelled() || state.account_epoch.load(Ordering::SeqCst) != self.epoch {
            return Ok(false);
        }
        let raw = secrets
            .resolve(ACCOUNT_SESSION_REF)
            .map_err(|error| CloudError::from_secret_store(&error))?;
        // activityToken 的惰性回写只改派生字段：租约仍按身份凭据（cookie+用户）判同。
        let current = raw
            .as_deref()
            .and_then(|raw| serde_json::from_str::<StoredSession>(raw).ok());
        Ok(match (raw.as_deref(), current) {
            (Some(raw), _) if raw == self.raw => true,
            (_, Some(current)) => {
                current.cookie == self.cookie && current.account.user_id == self.user_id
            }
            _ => false,
        })
    }

    pub(crate) fn clear_if_current(
        &self,
        state: &CloudState,
        secrets: &dyn SecretStore,
    ) -> Result<bool, CloudError> {
        if self.cancel.is_cancelled() {
            return Ok(false);
        }
        clear_session_if_current(secrets, &self.raw, Some((state, self.epoch)))
    }
}

pub(crate) fn room_account_lease(
    state: &CloudState,
    secrets: &dyn SecretStore,
    expected_user_id: u64,
) -> Result<RoomAccountLease, CloudError> {
    // Same gate as every writer, including same-byte login and logout initiation.
    let _guard = account_session_gate()?;
    let raw = secrets
        .resolve(ACCOUNT_SESSION_REF)
        .map_err(|error| CloudError::from_secret_store(&error))?
        .ok_or_else(|| CloudError::new(CloudErrorCode::NotAuthenticated, "多人房间需要登录"))?;
    let session: StoredSession = serde_json::from_str(&raw)
        .map_err(|_| CloudError::new(CloudErrorCode::NotAuthenticated, "账号凭据不可用"))?;
    if expected_user_id == 0
        || expected_user_id > 9_007_199_254_740_991
        || session.account.user_id != expected_user_id
    {
        return Err(CloudError::new(
            CloudErrorCode::StateMismatch,
            "登录身份已变化",
        ));
    }
    let cancellation = state
        .room_account_cancel
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .child_token();
    Ok(RoomAccountLease {
        user_id: session.account.user_id,
        epoch: state.account_epoch.load(Ordering::SeqCst),
        cancel: cancellation,
        raw,
        cookie: session.cookie,
    })
}

/// 资料请求只冻结快照；损坏记录也不能让旧读取删除并发写入的新凭据。
fn read_profile_session_snapshot(
    secrets: &dyn SecretStore,
) -> Result<Option<StoredSession>, CloudError> {
    load_session_record(secrets, false)
}

/// Arena freezes the actual protected account and detects logout/login generations.
/// This internal type and accessor are never exposed through IPC.
pub(crate) struct ArenaAccountSnapshot {
    pub user_id: Option<u64>,
    pub cookie: Option<String>,
    pub activity_token: Option<String>,
    pub fingerprint: String,
}

pub(crate) fn arena_account_snapshot(
    state: &CloudState,
    secrets: &dyn SecretStore,
) -> Result<ArenaAccountSnapshot, CloudError> {
    let raw = secrets
        .resolve(ACCOUNT_SESSION_REF)
        .map_err(|_| CloudError::new(CloudErrorCode::StorageUnavailable, "账号凭据存储不可用"))?;
    let epoch = state.account_epoch.load(Ordering::SeqCst);
    let session = raw
        .as_deref()
        .map(serde_json::from_str::<StoredSession>)
        .transpose()
        .map_err(|_| {
            CloudError::new(CloudErrorCode::NotAuthenticated, "账号凭据损坏，请重新登录")
        })?;
    // 指纹只覆盖身份凭据（cookie+到期+账号）：派生的 activityToken 惰性回写
    // 会改动序列化字节，但不得据此判定会话已切换。
    let material = session.as_ref().map_or_else(
        || raw.clone().unwrap_or_default().into_bytes(),
        |s| {
            format!(
                "{}\u{0}{}\u{0}{}",
                s.cookie,
                s.session_expires_at.as_deref().unwrap_or_default(),
                s.account.user_id
            )
            .into_bytes()
        },
    );
    let fingerprint = format!("{epoch}:{}", crate::sha256::hex(Sha256::digest(&material)));
    Ok(ArenaAccountSnapshot {
        user_id: session.as_ref().map(|s| s.account.user_id),
        cookie: session.as_ref().map(|s| s.cookie.clone()),
        activity_token: session.and_then(|s| s.activity_token),
        fingerprint,
    })
}

/// Arena 托管生成发往 Hono 的账号凭据：生产端固定在 bearer 模式、不解析
/// Better Auth 会话 cookie；这里用本会话 cookie 向 Web origin 换取带签名的
/// activity token（与 Web 端访问托管生成的既有认证机制同源）。
/// 复用未过期的 token；缺失或过期时在显式派发前现取并原子回写——
/// 回写只追加派生字段，不改变身份指纹，也不打断在途生成/房间租约。
/// 凭据只经 native 内存与 keyring：不过 IPC、不进入 renderer。
pub(crate) async fn arena_activity_token(
    state: &CloudState,
    secrets: &dyn SecretStore,
    expected_user_id: u64,
) -> Result<String, CloudError> {
    let Some(snapshot) = load_session_snapshot(state, secrets)? else {
        return Err(CloudError::new(
            CloudErrorCode::NotAuthenticated,
            "需要登录账号",
        ));
    };
    if snapshot.session.account.user_id != expected_user_id {
        return Err(CloudError::new(
            CloudErrorCode::StateMismatch,
            "登录身份已变化",
        ));
    }
    if !activity_token_needs_refresh(snapshot.session.activity_token.as_deref()) {
        return Ok(snapshot
            .session
            .activity_token
            .clone()
            .expect("fresh token"));
    }
    let credentials = verify_session_credentials(state, &snapshot.session).await?;
    let token = credentials
        .activity_token
        .clone()
        .ok_or_else(|| CloudError::invalid_response("会话校验"))?;
    if activity_token_needs_refresh(Some(&token)) {
        return Err(CloudError::invalid_response("会话校验"));
    }
    persist_session_credentials(state, secrets, &snapshot, &credentials)?;
    Ok(token)
}

/// 原租约覆盖等待换证的整个过程；同账号重登也不能复活旧 attach。
pub(crate) async fn room_auth_key(
    state: &CloudState,
    secrets: &dyn SecretStore,
    lease: &RoomAccountLease,
) -> Result<String, CloudError> {
    let stale = || CloudError::new(CloudErrorCode::StateMismatch, "登录身份已变化");
    if !lease.is_current(state, secrets)? {
        return Err(stale());
    }
    let snapshot = load_session_snapshot(state, secrets)?.ok_or_else(stale)?;
    if snapshot.epoch != lease.epoch
        || snapshot.session.cookie != lease.cookie
        || snapshot.session.account.user_id != lease.user_id
    {
        return Err(stale());
    }
    let key = if let Some(key) = &snapshot.session.auth_key {
        key.clone()
    } else {
        let credentials = tokio::select! {
            biased;
            _ = lease.cancel.cancelled() => return Err(stale()),
            result = verify_session_credentials(state, &snapshot.session) => result?,
        };
        let key = credentials
            .auth_key
            .clone()
            .ok_or_else(|| CloudError::invalid_response("会话校验"))?;
        persist_session_credentials(state, secrets, &snapshot, &credentials)?;
        key
    };
    if !lease.is_current(state, secrets)? {
        return Err(stale());
    }
    Ok(key)
}

struct SessionCredentials {
    activity_token: Option<String>,
    auth_key: Option<String>,
}

/// `/api/auth/verify`：会话 cookie → activity token 与 Room Bearer authKey。
/// 返回的 user.id 必须等于本地会话身份，否则视为身份漂移。
async fn verify_session_credentials(
    state: &CloudState,
    session: &StoredSession,
) -> Result<SessionCredentials, CloudError> {
    let response = authed_request(
        &state.http,
        reqwest::Method::POST,
        &state.origin,
        VERIFY_PATH,
        session,
    )
    .timeout(SHORT_REQUEST_TIMEOUT)
    .send()
    .await
    .map_err(|error| CloudError::network("会话校验", &error))?;
    let status = response.status().as_u16();
    if !response.status().is_success() {
        let code = match status {
            401 | 403 => CloudErrorCode::NotAuthenticated,
            400 | 404 => CloudErrorCode::InvalidResponse,
            _ => CloudErrorCode::ServerUnavailable,
        };
        return Err(CloudError::new(
            code,
            format!("会话校验被拒绝（HTTP {status}）"),
        ));
    }
    let payload = response
        .json::<serde_json::Value>()
        .await
        .map_err(|_| CloudError::invalid_response("会话校验"))?;
    let verified_user = payload
        .get("user")
        .and_then(|user| user.get("id"))
        .and_then(serde_json::Value::as_u64);
    if verified_user != Some(session.account.user_id) {
        return Err(CloudError::new(
            CloudErrorCode::StateMismatch,
            "服务端会话身份已变化",
        ));
    }
    let credential = |field: &str| {
        payload
            .get(field)
            .and_then(serde_json::Value::as_str)
            .filter(|value| {
                !value.is_empty()
                    && value.len() <= 8 * 1024
                    && !value.chars().any(char::is_whitespace)
            })
            .map(str::to_owned)
    };
    Ok(SessionCredentials {
        activity_token: credential("activityToken"),
        auth_key: credential("authKey"),
    })
}

/// 原子区内按身份与 epoch 合并当前记录，不覆盖另一种凭据的并发回填。
fn persist_session_credentials(
    state: &CloudState,
    secrets: &dyn SecretStore,
    observed: &SessionSnapshot,
    credentials: &SessionCredentials,
) -> Result<(), CloudError> {
    let guard = account_session_gate()?;
    let current = secrets
        .resolve(ACCOUNT_SESSION_REF)
        .map_err(|error| CloudError::from_secret_store(&error))?;
    if state.account_epoch.load(Ordering::SeqCst) != observed.epoch
        || !same_session_identity(current.as_deref(), &observed.session)
    {
        return Err(CloudError::new(
            CloudErrorCode::StateMismatch,
            "登录身份已变化",
        ));
    }
    let mut session: StoredSession =
        serde_json::from_str(current.as_deref().expect("matched session"))
            .map_err(|_| CloudError::new(CloudErrorCode::InternalError, "会话记录损坏"))?;
    if let Some(token) = &credentials.activity_token {
        session.activity_token = Some(token.clone());
    }
    if let Some(key) = &credentials.auth_key {
        session.auth_key = Some(key.clone());
    }
    write_session_record(&guard, secrets, &session)
}

/* ── HTTP 客户端与请求构造 ─────────────────────────────────────────────── */

fn cloud_client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        // 与 Direct 通路一致：不信任环境代理（凭据不经过第三方转发）。
        .no_proxy()
        // 项目 API 不应发生重定向；跟随重定向可能把 cookie 带到未审计目标。
        .redirect(reqwest::redirect::Policy::none())
        // 只保留连接超时。client 级 `timeout` 是「连接 + 整个 response body」
        // 的总 deadline——hosted SSE 超过它会被 reqwest 主动截断；短请求的
        // 总时限在各 RequestBuilder 上显式设置（SHORT_REQUEST_TIMEOUT）。
        .connect_timeout(SHORT_REQUEST_TIMEOUT)
}

fn build_cloud_client() -> Result<reqwest::Client, CloudError> {
    cloud_client_builder().build().map_err(|error| {
        CloudError::new(
            CloudErrorCode::InternalError,
            format!("cloud client 初始化失败：{error}"),
        )
    })
}

fn base_request(
    client: &reqwest::Client,
    method: reqwest::Method,
    origin: &str,
    path: &str,
) -> reqwest::RequestBuilder {
    // Origin 固定为服务 origin：BA originCheck 只在带 Cookie 时校验，而 baseURL
    // origin 恒为 trusted，因此该值对带凭据请求始终合法，对无凭据请求无害。
    client
        .request(method, format!("{origin}{path}"))
        .header(reqwest::header::ORIGIN, origin)
        .header(reqwest::header::ACCEPT, "application/json")
}

fn authed_request(
    client: &reqwest::Client,
    method: reqwest::Method,
    origin: &str,
    path: &str,
    session: &StoredSession,
) -> reqwest::RequestBuilder {
    base_request(client, method, origin, path).header(reqwest::header::COOKIE, &session.cookie)
}

/* ── PKCE / state / 随机数 ─────────────────────────────────────────────── */

fn random_base64url(byte_count: usize) -> Result<String, CloudError> {
    let mut bytes = vec![0u8; byte_count];
    getrandom::fill(&mut bytes)
        .map_err(|_| CloudError::new(CloudErrorCode::InternalError, "无法生成登录所需的随机数"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub(crate) fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn build_authorize_url(origin: &str, state: &str, challenge: &str, redirect_uri: &str) -> String {
    let mut url = url::Url::parse(&format!("{origin}{AUTHORIZE_PATH}"))
        .expect("fixed authorize path must parse");
    url.query_pairs_mut()
        .append_pair("state", state)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("redirect_uri", redirect_uri);
    url.to_string()
}

/* ── loopback 回跳监听 ─────────────────────────────────────────────────── */

#[derive(Debug)]
struct CallbackOutcome {
    code: String,
}

const CALLBACK_OK_HTML: &str = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>MahoShojo</title></head><body style=\"font-family:sans-serif;text-align:center;padding-top:4em\"><h2>授权完成</h2><p>可以关闭本页并返回 MahoShojo 桌面客户端。</p></body></html>";
const CALLBACK_REJECT_HTML: &str = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>MahoShojo</title></head><body style=\"font-family:sans-serif;text-align:center;padding-top:4em\"><h2>授权失败</h2><p>回跳参数无效，请返回桌面客户端重新发起登录。</p></body></html>";

fn parse_callback_request(
    request_head: &str,
    expected_state: &str,
) -> Result<CallbackOutcome, CloudError> {
    let request_line = request_head
        .lines()
        .next()
        .ok_or_else(|| CloudError::new(CloudErrorCode::InvalidResponse, "空的回跳请求"))?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    if method != "GET" {
        return Err(CloudError::new(
            CloudErrorCode::InvalidResponse,
            "回跳只接受 GET 请求",
        ));
    }
    let parsed = url::Url::parse(&format!("http://127.0.0.1{target}"))
        .map_err(|_| CloudError::new(CloudErrorCode::InvalidResponse, "回跳目标无法解析"))?;
    if parsed.path() != LOOPBACK_CALLBACK_PATH {
        return Err(CloudError::new(
            CloudErrorCode::InvalidResponse,
            "回跳路径不匹配",
        ));
    }
    let mut code = None;
    let mut state = None;
    for (key, value) in parsed.query_pairs() {
        match key.as_ref() {
            "code" => code = Some(value.into_owned()),
            "state" => state = Some(value.into_owned()),
            _ => {}
        }
    }
    if state.as_deref() != Some(expected_state) {
        // state 不匹配 = 跨站伪造或串流的证据，fail closed 立即终止本次登录。
        return Err(CloudError::new(
            CloudErrorCode::StateMismatch,
            "回跳 state 与本次登录不匹配",
        ));
    }
    let code =
        code.ok_or_else(|| CloudError::new(CloudErrorCode::InvalidResponse, "回跳缺少授权码"))?;
    if code.len() != 43
        || !code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(CloudError::new(
            CloudErrorCode::InvalidResponse,
            "回跳授权码形态非法",
        ));
    }
    Ok(CallbackOutcome { code })
}

async fn write_callback_response(stream: &mut tokio::net::TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// 监听单次 loopback 回跳。
///
/// 只接受一次有效回调就关闭监听；任何非匹配请求也立即终止流程（state 校验
/// 失败是 CSRF 证据，继续等待只会让攻击面变长而不是更安全）。
async fn run_callback_listener(
    listener: tokio::net::TcpListener,
    expected_state: String,
    cancel: CancellationToken,
    deadline: Instant,
    sender: oneshot::Sender<Result<CallbackOutcome, CloudError>>,
) {
    let outcome = async {
        let accept = tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                return Err(CloudError::new(CloudErrorCode::Cancelled, "登录已取消"));
            }
            _ = tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)) => {
                return Err(CloudError::new(CloudErrorCode::Timeout, "等待浏览器授权超时"));
            }
            result = listener.accept() => result,
        };
        let (mut stream, _peer): (tokio::net::TcpStream, SocketAddr) = accept.map_err(|error| {
            CloudError::new(
                CloudErrorCode::InternalError,
                format!("回跳监听失败：{error}"),
            )
        })?;

        let mut buffer = Vec::with_capacity(1024);
        let head = loop {
            if buffer.len() >= CALLBACK_MAX_BYTES {
                return Err(CloudError::new(
                    CloudErrorCode::InvalidResponse,
                    "回跳请求超出大小上限",
                ));
            }
            let read = tokio::select! {
                biased;
                _ = cancel.cancelled() => {
                    return Err(CloudError::new(CloudErrorCode::Cancelled, "登录已取消"));
                }
                result = tokio::time::timeout(CALLBACK_READ_TIMEOUT, stream.read_buf(&mut buffer)) => {
                    result.map_err(|_| {
                        CloudError::new(CloudErrorCode::Timeout, "回跳请求读取超时")
                    })?
                    .map_err(|error| {
                        CloudError::new(CloudErrorCode::NetworkError, format!("回跳读取失败：{error}"))
                    })?
                }
            };
            if read == 0 {
                return Err(CloudError::new(
                    CloudErrorCode::InvalidResponse,
                    "回跳连接被对端关闭",
                ));
            }
            if let Some(end) = find_subslice(&buffer, b"\r\n\r\n") {
                break String::from_utf8_lossy(&buffer[..end]).to_string();
            }
        };

        match parse_callback_request(&head, &expected_state) {
            Ok(outcome) => {
                write_callback_response(&mut stream, "200 OK", CALLBACK_OK_HTML).await;
                Ok(outcome)
            }
            Err(error) => {
                write_callback_response(&mut stream, "400 Bad Request", CALLBACK_REJECT_HTML).await;
                Err(error)
            }
        }
    }
    .await;

    let _ = sender.send(outcome);
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

/* ── 登录流程状态 ──────────────────────────────────────────────────────── */

struct LoginFlow {
    /// PKCE verifier 只存在于 native 内存，从不进 IPC 返回值。
    verifier: String,
    cancel: CancellationToken,
    deadline: Instant,
    receiver: Mutex<Option<oneshot::Receiver<Result<CallbackOutcome, CloudError>>>>,
}

/// 云通路的 managed state：HTTP client、origin 与进行中的登录流程表。
pub struct CloudState {
    account_epoch: AtomicU64,
    room_account_cancel: Mutex<CancellationToken>,
    http: reqwest::Client,
    origin: String,
    flows: Mutex<HashMap<String, Arc<LoginFlow>>>,
}

impl CloudState {
    /// Called only while the account writer gate is held. Cancellation only wakes
    /// async waiters; no callback reads keyring or re-enters the gate synchronously.
    fn revoke_room_leases(&self) {
        let mut current = self
            .room_account_cancel
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        current.cancel();
        *current = CancellationToken::new();
    }

    pub fn new() -> Result<Self, CloudError> {
        Ok(Self {
            http: build_cloud_client()?,
            origin: cloud_origin(),
            flows: Mutex::new(HashMap::new()),
            account_epoch: AtomicU64::new(0),
            room_account_cancel: Mutex::new(CancellationToken::new()),
        })
    }

    /// 测试专用：把 origin 指向 mock server。
    #[cfg(test)]
    pub(crate) fn with_origin(origin: &str) -> Self {
        Self {
            http: build_cloud_client().expect("test cloud client"),
            origin: origin.to_string(),
            flows: Mutex::new(HashMap::new()),
            account_epoch: AtomicU64::new(0),
            room_account_cancel: Mutex::new(CancellationToken::new()),
        }
    }

    /// 公开缓存的来源 scope 与云 origin 同源——命令面经它把读取限定在
    /// 「当前这个云端来源」的缓存行，renderer 不提供 scope。
    pub(crate) fn origin(&self) -> &str {
        &self.origin
    }

    fn lookup_flow(&self, flow_id: &str) -> Result<Arc<LoginFlow>, CloudError> {
        self.flows
            .lock()
            .map_err(|_| CloudError::new(CloudErrorCode::InternalError, "登录流程表不可用"))?
            .get(flow_id)
            .cloned()
            .ok_or_else(|| CloudError::new(CloudErrorCode::FlowNotFound, "登录流程不存在或已结束"))
    }

    fn remove_flow(&self, flow_id: &str) {
        if let Ok(mut flows) = self.flows.lock() {
            flows.remove(flow_id);
        }
    }
}

/* ── exchange 响应解析 ─────────────────────────────────────────────────── */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExchangeResponse {
    #[allow(dead_code)]
    protocol_version: Option<String>,
    account: ExchangeAccount,
    session_expires_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExchangeAccount {
    user_id: u64,
    username: String,
    display_name: Option<String>,
}

/// 从 `Set-Cookie` 中提取 Better Auth 会话 cookie 对（`name=value`）。
/// 兼容 `__Secure-` 前缀名；其余 cookie（session_data 缓存等）不存。
fn extract_ba_session_cookie(headers: &reqwest::header::HeaderMap) -> Option<String> {
    for value in headers.get_all(reqwest::header::SET_COOKIE) {
        let Ok(text) = value.to_str() else { continue };
        let Some(pair) = text.split(';').next() else {
            continue;
        };
        let pair = pair.trim();
        if pair.starts_with("better-auth.session_token=")
            || pair.starts_with("__Secure-better-auth.session_token=")
        {
            return Some(pair.to_string());
        }
    }
    None
}

async fn exchange_grant(
    state: &CloudState,
    code: &str,
    verifier: &str,
) -> Result<StoredSession, CloudError> {
    let body = serde_json::json!({
        "protocolVersion": PROTOCOL_VERSION,
        "code": code,
        "codeVerifier": verifier,
    });
    let response = base_request(
        &state.http,
        reqwest::Method::POST,
        &state.origin,
        EXCHANGE_PATH,
    )
    .header(reqwest::header::CONTENT_TYPE, "application/json")
    .json(&body)
    .timeout(SHORT_REQUEST_TIMEOUT)
    .send()
    .await
    .map_err(|error| CloudError::network("会话交换", &error))?;

    if !response.status().is_success() {
        let status = response.status().as_u16();
        let code = match status {
            400 | 401 | 403 => CloudErrorCode::NotAuthenticated,
            429 => CloudErrorCode::ServerUnavailable,
            _ => CloudErrorCode::ServerUnavailable,
        };
        return Err(CloudError::new(
            code,
            format!("会话交换被拒绝（HTTP {status}），请重新发起登录"),
        ));
    }

    let cookie = extract_ba_session_cookie(response.headers()).ok_or_else(|| {
        CloudError::new(CloudErrorCode::InvalidResponse, "交换响应缺少会话 cookie")
    })?;

    let payload = response
        .json::<ExchangeResponse>()
        .await
        .map_err(|_| CloudError::invalid_response("会话交换"))?;

    if payload.protocol_version.as_deref() != Some(PROTOCOL_VERSION) {
        return Err(CloudError::new(
            CloudErrorCode::ProtocolMismatch,
            "服务端授权协议版本与客户端不匹配，请升级应用",
        ));
    }

    let mut session = StoredSession {
        cookie,
        activity_token: None,
        auth_key: None,
        session_expires_at: Some(payload.session_expires_at),
        account: CloudAccountRecord {
            user_id: payload.account.user_id,
            username: payload.account.username,
            display_name: payload.account.display_name,
        },
    };
    // 登录完成顺手换好 hosted 与 Room 所需的派生凭据。失败不阻断登录本身——
    // 会话 cookie 仍有效，首次 hosted 请求时按旧会话路径惰性补取并报真实错误。
    if let Ok(credentials) = verify_session_credentials(state, &session).await {
        session.activity_token = credentials.activity_token;
        session.auth_key = credentials.auth_key;
    }
    Ok(session)
}

/* ── 命令实现 ──────────────────────────────────────────────────────────── */

/// 打开系统浏览器到授权页。测试构建不触碰宿主浏览器（单测不能弹出 UI）。
#[cfg(not(test))]
fn open_authorize_url(authorize_url: &str) {
    if let Err(error) = open::that(authorize_url) {
        eprintln!("mahoshojo: 自动打开系统浏览器失败（{error}），授权 URL 已提供给用户手动访问");
    }
}

#[cfg(test)]
fn open_authorize_url(_authorize_url: &str) {}

/// `cloud_login_begin`：绑定 loopback listener、生成 state+PKCE、打开系统浏览器。
pub async fn cloud_login_begin(state: &CloudState) -> Result<CloudLoginBeginResponse, CloudError> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|error| {
            CloudError::new(
                CloudErrorCode::InternalError,
                format!("无法绑定回跳监听：{error}"),
            )
        })?;
    let port = listener
        .local_addr()
        .map_err(|error| {
            CloudError::new(
                CloudErrorCode::InternalError,
                format!("无法读取回跳端口：{error}"),
            )
        })?
        .port();

    let flow_id = random_base64url(16)?;
    let pkce_state = random_base64url(32)?;
    let verifier = random_base64url(48)?;
    let challenge = pkce_challenge(&verifier);
    let redirect_uri = format!("http://127.0.0.1:{port}{LOOPBACK_CALLBACK_PATH}");
    let authorize_url = build_authorize_url(&state.origin, &pkce_state, &challenge, &redirect_uri);

    let cancel = CancellationToken::new();
    let (sender, receiver) = oneshot::channel();
    let deadline = Instant::now() + LOGIN_DEADLINE;

    tokio::spawn(run_callback_listener(
        listener,
        pkce_state,
        cancel.clone(),
        deadline,
        sender,
    ));

    state
        .flows
        .lock()
        .map_err(|_| CloudError::new(CloudErrorCode::InternalError, "登录流程表不可用"))?
        .insert(
            flow_id.clone(),
            Arc::new(LoginFlow {
                verifier,
                cancel,
                deadline,
                receiver: Mutex::new(Some(receiver)),
            }),
        );

    // 浏览器打开失败不致命：URL 已返回给 renderer，用户可手动复制。
    open_authorize_url(&authorize_url);

    Ok(CloudLoginBeginResponse {
        flow_id,
        authorize_url,
    })
}

/// `cloud_login_await`：等待回跳 → 交换会话 → 存凭据。每个 flow 只消费一次。
pub async fn cloud_login_await(
    state: &CloudState,
    flow_id: &str,
    secrets: &dyn SecretStore,
) -> Result<CloudLoginOutcome, CloudError> {
    let flow = state.lookup_flow(flow_id)?;

    // 只有取到 receiver 的消费者才有资格在 terminal path 移除 flow——重复 await
    // 只返回 FlowInProgress，不得碰仍在进行的登录（否则后续 cancel 找不到 flow）。
    let receiver = {
        let mut slot = flow
            .receiver
            .lock()
            .map_err(|_| CloudError::new(CloudErrorCode::InternalError, "登录流程状态不可用"))?;
        slot.take().ok_or_else(|| {
            CloudError::new(CloudErrorCode::FlowInProgress, "该登录流程已在等待中")
        })?
    };

    let outcome = async {
        let callback = tokio::select! {
            biased;
            _ = flow.cancel.cancelled() => {
                return Err(CloudError::new(CloudErrorCode::Cancelled, "登录已取消"));
            }
            _ = tokio::time::sleep_until(tokio::time::Instant::from_std(flow.deadline)) => {
                return Err(CloudError::new(CloudErrorCode::Timeout, "等待浏览器授权超时"));
            }
            result = receiver => {
                result.map_err(|_| {
                    CloudError::new(CloudErrorCode::InternalError, "回跳通道被意外关闭")
                })?
            }
        }?;

        let session = tokio::select! {
            biased;
            _ = flow.cancel.cancelled() => {
                return Err(CloudError::new(CloudErrorCode::Cancelled, "登录已取消"));
            }
            result = exchange_grant(state, &callback.code, &flow.verifier) => result,
        }?;

        store_login_session(state, secrets, &session)?;
        Ok(session)
    }
    .await;

    state.remove_flow(flow_id);

    Ok(match outcome {
        Ok(session) => CloudLoginOutcome::SignedIn {
            account: CloudAccountSummary::from(&session.account),
            session_expires_at: session.session_expires_at.unwrap_or_default(),
        },
        Err(error) if error.code == CloudErrorCode::Cancelled => CloudLoginOutcome::Cancelled,
        Err(error) => CloudLoginOutcome::Failed {
            code: error.code,
            message: error.message,
        },
    })
}

/// `cloud_login_cancel`：显式取消一个进行中的登录流程。
pub fn cloud_login_cancel(state: &CloudState, flow_id: &str) -> bool {
    let flow = match state.lookup_flow(flow_id) {
        Ok(flow) => flow,
        Err(_) => return false,
    };
    flow.cancel.cancel();
    state.remove_flow(flow_id);
    true
}

/* ── 会话状态 / 注销 / 在线探测 ────────────────────────────────────────── */

/// Better Auth 的无会话响应是顶层 `null`；也兼容显式双 null 的旧 envelope。
/// 缺字段、错误 envelope 或不完整身份不能当作「已过期」清凭据，更不能确认登录。
fn has_active_server_session(payload: &serde_json::Value) -> Result<bool, CloudError> {
    use serde_json::Value;

    if payload.is_null() {
        return Ok(false);
    }
    match (payload.get("session"), payload.get("user")) {
        (Some(Value::Null), Some(Value::Null)) => Ok(false),
        (Some(Value::Object(session)), Some(Value::Object(user))) => {
            let session_id = session.get("id").and_then(Value::as_str);
            let user_id = session.get("userId").and_then(Value::as_str);
            let expires_at = session.get("expiresAt").and_then(Value::as_str);
            if session_id.is_some_and(|id| !id.is_empty())
                && user_id.is_some_and(|id| !id.is_empty())
                && user_id == user.get("id").and_then(Value::as_str)
                && expires_at.is_some_and(|value| {
                    time::OffsetDateTime::parse(
                        value,
                        &time::format_description::well_known::Rfc3339,
                    )
                    .is_ok()
                })
            {
                // 只验证服务端形状，不用本机时钟或初次授权时缓存的期限否认滑动续期。
                Ok(true)
            } else {
                Err(CloudError::invalid_response("会话状态查询"))
            }
        }
        _ => Err(CloudError::invalid_response("会话状态查询")),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCachedAccount {
    pub account: CloudAccountSummary,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_expires_at: Option<String>,
}

/// `cloud_cached_account`：本机凭据存储里的账号摘要（未经服务端确认）。
///
/// cached-first 启动身份——renderer 据此在后台 `cloud_auth_status` 给出验证
/// 结论之前先把顶栏画成已登录用户名。只读 OS 凭据存储、不发网络请求；
/// 返回 `None` 即本机没有已保存账号（此时 `cloud_auth_status` 也只可能是
/// signed-out，不需要再问服务端）。
pub fn cloud_cached_account(
    state: &CloudState,
    secrets: &dyn SecretStore,
) -> Result<Option<CloudCachedAccount>, CloudError> {
    Ok(
        load_session_for(state, secrets)?.map(|session| CloudCachedAccount {
            account: CloudAccountSummary::from(&session.account),
            session_expires_at: session.session_expires_at,
        }),
    )
}

/// `cloud_auth_status`：本地凭据 + 服务端确认，区分 unreachable / expired。
pub async fn cloud_auth_status(
    state: &CloudState,
    secrets: &dyn SecretStore,
) -> Result<CloudSessionStatus, CloudError> {
    let Some(snapshot) = load_session_snapshot(state, secrets)? else {
        return Ok(CloudSessionStatus::SignedOut);
    };

    let session = &snapshot.session;
    let response = authed_request(
        &state.http,
        reqwest::Method::GET,
        &state.origin,
        GET_SESSION_PATH,
        session,
    )
    .timeout(SHORT_REQUEST_TIMEOUT)
    .send()
    .await;

    let response = match response {
        Ok(response) => response,
        Err(_) => return Ok(CloudSessionStatus::Unreachable),
    };

    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        // 服务端否认本次快照；仅清理仍属该快照的凭据，并如实报告。
        clear_session_if_current(secrets, &snapshot.raw, Some((state, snapshot.epoch)))?;
        return Ok(CloudSessionStatus::Expired);
    }
    if !response.status().is_success() {
        return Ok(CloudSessionStatus::Unreachable);
    }

    // 空正文仍是协议错误，不能用会把空正文归一成 null 的通用 JSON 读取器。
    let payload = response
        .json::<serde_json::Value>()
        .await
        .map_err(|_| CloudError::invalid_response("会话状态查询"))?;

    if has_active_server_session(&payload)? {
        Ok(CloudSessionStatus::Active {
            account: CloudAccountSummary::from(&session.account),
            session_expires_at: session.session_expires_at.clone(),
        })
    } else {
        clear_session_if_current(secrets, &snapshot.raw, Some((state, snapshot.epoch)))?;
        Ok(CloudSessionStatus::Expired)
    }
}

/// `/api/me/profile` 响应边界（P3 顶栏头像）。服务端头像已处理成 webp，
/// 但 native 不给 renderer 传任意字符串：正文有界读取、data URL 形状与
/// 字段长度双侧校验，违例一律 invalid-response。
const ME_PROFILE_RESPONSE_MAX_BYTES: usize = 768 * 1024;
const ME_PROFILE_AVATAR_MAX_CHARS: usize = 512 * 1024;
/// 服务端 `MAX_SIGNATURE_LENGTH` 是 120；上限放宽到 1024 仅为防御性边界，
/// 不是协议承诺。
const ME_PROFILE_SIGNATURE_MAX_CHARS: usize = 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudMeProfile {
    /// 本次查询所用凭据对应的账号 id——renderer 写缓存前据此核对
    /// 请求目标，构成 stale-response fence（登出/换号竞态不写错槽）。
    pub user_id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar_data_url: Option<String>,
}

/// `data:image/webp;base64,<payload>` 的精确形状门禁——服务端
/// `/api/me/profile` 明确只产出 webp，窄通道不为不存在的格式留扩展口；
/// 其余 data URL（`data:text/html`、`data:image/png`、`javascript:` 变体等）
/// 一律拒绝。
fn is_webp_data_url(url: &str) -> bool {
    let Some(payload) = url.strip_prefix("data:image/webp;base64,") else {
        return false;
    };
    !payload.is_empty()
        && payload
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '='))
}

/// `cloud_me_profile`：`/api/me/profile` 固定路由窄查询（顶栏头像/资料刷新）。
///
/// - renderer 拿不到 URL/method/cookie——全部是 native 常量与凭据存储；
/// - 无本地会话直接 `not-authenticated`，不产生网络请求；服务端 401 与
///   只报告认证失败，由宿主核对仍属当前会话后请求统一状态验证；
/// - 响应有界读取 + 形状校验；头像只投影 `data:image/webp;base64,`；
/// - `userId` 取自本地凭据的账号记录：renderer 据此做 stale-response
///   fence，登出/换号竞态下达的迟到响应不会写进错误账号的缓存槽。
pub async fn cloud_me_profile(
    state: &CloudState,
    secrets: &dyn SecretStore,
) -> Result<CloudMeProfile, CloudError> {
    let session = read_profile_session_snapshot(secrets)?.ok_or_else(|| {
        CloudError::new(CloudErrorCode::NotAuthenticated, "该操作需要登录云端账号")
    })?;

    let response = authed_request(
        &state.http,
        reqwest::Method::GET,
        &state.origin,
        ME_PROFILE_PATH,
        &session,
    )
    .timeout(SHORT_REQUEST_TIMEOUT)
    .send()
    .await
    .map_err(|error| CloudError::network("账号资料查询", &error))?;

    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        // 不在资料请求中删除凭据：该响应可能属于登录前的旧会话。
        // 宿主先隔离旧 owner，再由统一会话查询验证当前凭据。
        return Err(CloudError::new(
            CloudErrorCode::NotAuthenticated,
            "会话已被服务端否认",
        ));
    }
    if !status.is_success() {
        return Err(CloudError::new(
            CloudErrorCode::ServerUnavailable,
            format!("账号资料查询返回 {status}"),
        ));
    }

    let body = read_bounded_json(response, "账号资料查询", ME_PROFILE_RESPONSE_MAX_BYTES).await?;
    if body.get("success") != Some(&serde_json::Value::Bool(true)) {
        return Err(CloudError::invalid_response("账号资料查询"));
    }
    let profile = body
        .get("profile")
        .ok_or_else(|| CloudError::invalid_response("账号资料查询"))?;

    let signature = match profile.get("signature") {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(value))
            if value.chars().count() <= ME_PROFILE_SIGNATURE_MAX_CHARS =>
        {
            Some(value.clone())
        }
        _ => return Err(CloudError::invalid_response("账号资料查询")),
    };
    let avatar_data_url = match profile.get("avatarDataUrl") {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(value))
            if value.len() <= ME_PROFILE_AVATAR_MAX_CHARS && is_webp_data_url(value) =>
        {
            Some(value.clone())
        }
        _ => return Err(CloudError::invalid_response("账号资料查询")),
    };

    Ok(CloudMeProfile {
        user_id: session.account.user_id,
        signature,
        avatar_data_url,
    })
}

/// 与 TS 写入 DTO 一致：长度按 UTF-16 code unit 计（不是 Rust scalar 数）。
const PROFILE_SIGNATURE_MAX_LENGTH: usize = 120;
const MAX_SAFE_USER_ID: u64 = 9_007_199_254_740_991;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudSaveSignatureRequest {
    pub expected_user_id: u64,
    pub signature: String,
}

impl CloudSaveSignatureRequest {
    fn normalized_signature(&self) -> Result<String, CloudError> {
        if self.expected_user_id == 0
            || self.expected_user_id > MAX_SAFE_USER_ID
            || self.signature.encode_utf16().count() > PROFILE_SIGNATURE_MAX_LENGTH * 2
        {
            return Err(CloudError::new(
                CloudErrorCode::InvalidRequest,
                "个性签名请求超出允许范围",
            ));
        }
        let signature = self.signature.replace("\r\n", "\n");
        if signature.encode_utf16().count() > PROFILE_SIGNATURE_MAX_LENGTH {
            return Err(CloudError::new(
                CloudErrorCode::InvalidRequest,
                "个性签名不能超过 120 个 UTF-16 单位",
            ));
        }
        Ok(signature)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSaveSignatureResult {
    pub user_id: u64,
    pub signature: String,
}

/// 只投影服务端明确确认的文本，不能用请求正文/缺省空字符串伪造保存结果。
fn confirmed_signature(body: &serde_json::Value) -> Result<String, CloudError> {
    if body.get("success") != Some(&serde_json::Value::Bool(true)) {
        return Err(CloudError::invalid_response("个性签名保存"));
    }
    let signature = body
        .get("profile")
        .and_then(|profile| profile.get("signature"))
        .and_then(serde_json::Value::as_str)
        .filter(|value| value.encode_utf16().count() <= PROFILE_SIGNATURE_MAX_LENGTH)
        .ok_or_else(|| CloudError::invalid_response("个性签名保存"))?;
    Ok(signature.to_string())
}

/// 固定 PUT `/api/me/profile`：只写 signature；无 URL/header/任意 profile 入口。
/// expectedUserId 必须与发起时凭据账号匹配；迟到响应仍携带原账号 ID。
/// 401 仅报告认证失败，不删除可能已切换的新会话。网络不确定时不自动重放。
pub async fn cloud_save_me_profile_signature(
    state: &CloudState,
    secrets: &dyn SecretStore,
    request: CloudSaveSignatureRequest,
) -> Result<CloudSaveSignatureResult, CloudError> {
    let signature = request.normalized_signature()?;
    let session = load_session_for(state, secrets)?.ok_or_else(|| {
        CloudError::new(CloudErrorCode::NotAuthenticated, "该操作需要登录云端账号")
    })?;
    if session.account.user_id != request.expected_user_id {
        return Err(CloudError::new(
            CloudErrorCode::NotAuthenticated,
            "当前账号已改变，请重新确认个性签名的所属账号",
        ));
    }
    // reqwest 默认可能重试协议 NACK；该写入独立禁用底层重试，不改变其它云通路。
    let http = cloud_client_builder()
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| CloudError::new(CloudErrorCode::InternalError, "签名保存客户端初始化失败"))?;
    let response = authed_request(
        &http,
        reqwest::Method::PUT,
        &state.origin,
        ME_PROFILE_PATH,
        &session,
    )
    .timeout(SHORT_REQUEST_TIMEOUT)
    .json(&serde_json::json!({ "signature": signature }))
    .send()
    .await
    .map_err(|error| CloudError::network("个性签名保存", &error))?;

    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(CloudError::new(
            CloudErrorCode::NotAuthenticated,
            "会话已被服务端否认，请重新验证账号",
        ));
    }
    if !status.is_success() {
        return Err(CloudError::new(
            CloudErrorCode::ServerUnavailable,
            format!("个性签名保存返回 {status}"),
        ));
    }
    let body = read_bounded_json(response, "个性签名保存", ME_PROFILE_RESPONSE_MAX_BYTES).await?;
    Ok(CloudSaveSignatureResult {
        user_id: session.account.user_id,
        signature: confirmed_signature(&body)?,
    })
}

/// Web JSON 路径的现有压缩输出上限；不新增原图大小或像素限制。
const PROFILE_AVATAR_MAX_BASE64_LENGTH: usize = 350_000;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudSaveAvatarRequest {
    pub expected_user_id: u64,
    pub avatar_webp_base64: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudClearAvatarRequest {
    pub expected_user_id: u64,
}

fn valid_avatar_base64(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= PROFILE_AVATAR_MAX_BASE64_LENGTH
        && STANDARD.decode(value).is_ok()
}

fn validate_profile_owner(user_id: u64) -> Result<(), CloudError> {
    if user_id == 0 || user_id > MAX_SAFE_USER_ID {
        return Err(CloudError::new(
            CloudErrorCode::InvalidRequest,
            "头像请求账号无效",
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAvatarResult {
    pub user_id: u64,
    /// null 仅由成功 DELETE 投影；PUT 必须有服务端确认的 WebP data URL。
    pub avatar_data_url: Option<String>,
}

fn confirmed_avatar(body: &serde_json::Value, clear: bool) -> Result<Option<String>, CloudError> {
    if body.get("success") != Some(&serde_json::Value::Bool(true)) {
        return Err(CloudError::invalid_response("头像保存"));
    }
    if clear {
        return Ok(None);
    }
    let value = body
        .get("avatarDataUrl")
        .and_then(serde_json::Value::as_str)
        .filter(|value| {
            value
                .strip_prefix("data:image/webp;base64,")
                .is_some_and(valid_avatar_base64)
        })
        .ok_or_else(|| CloudError::invalid_response("头像保存"))?;
    Ok(Some(value.to_string()))
}

/// 私有窄实现只由两个固定命令调用；renderer 无法选择方法、路径或凭据。
async fn write_me_profile_avatar(
    state: &CloudState,
    secrets: &dyn SecretStore,
    expected_user_id: u64,
    avatar_webp_base64: Option<String>,
) -> Result<CloudAvatarResult, CloudError> {
    validate_profile_owner(expected_user_id)?;
    if avatar_webp_base64
        .as_deref()
        .is_some_and(|value| !valid_avatar_base64(value))
    {
        return Err(CloudError::new(
            CloudErrorCode::InvalidRequest,
            "头像必须是有界、完整的纯 base64",
        ));
    }
    let session = read_profile_session_snapshot(secrets)?.ok_or_else(|| {
        CloudError::new(CloudErrorCode::NotAuthenticated, "该操作需要登录云端账号")
    })?;
    if session.account.user_id != expected_user_id {
        return Err(CloudError::new(
            CloudErrorCode::NotAuthenticated,
            "当前账号已改变，请重新确认头像所属账号",
        ));
    }
    let http = cloud_client_builder()
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| CloudError::new(CloudErrorCode::InternalError, "头像保存客户端初始化失败"))?;
    let clear = avatar_webp_base64.is_none();
    let mut builder = authed_request(
        &http,
        if clear {
            reqwest::Method::DELETE
        } else {
            reqwest::Method::PUT
        },
        &state.origin,
        ME_PROFILE_AVATAR_PATH,
        &session,
    )
    .timeout(SHORT_REQUEST_TIMEOUT);
    if let Some(value) = avatar_webp_base64 {
        builder = builder.json(&serde_json::json!({ "avatarWebpBase64": value }));
    }
    let response = builder
        .send()
        .await
        .map_err(|error| CloudError::network("头像保存", &error))?;
    let status = response.status();
    // 写操作不清凭据，不做 compare-then-delete，也不在未知结果后重放。
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(CloudError::new(
            CloudErrorCode::NotAuthenticated,
            "会话已被服务端否认，请重新验证账号",
        ));
    }
    if !status.is_success() {
        return Err(CloudError::new(
            CloudErrorCode::ServerUnavailable,
            format!("头像保存返回 {status}"),
        ));
    }
    let body = read_bounded_json(response, "头像保存", ME_PROFILE_RESPONSE_MAX_BYTES).await?;
    Ok(CloudAvatarResult {
        user_id: session.account.user_id,
        avatar_data_url: confirmed_avatar(&body, clear)?,
    })
}

pub async fn cloud_save_me_profile_avatar(
    state: &CloudState,
    secrets: &dyn SecretStore,
    request: CloudSaveAvatarRequest,
) -> Result<CloudAvatarResult, CloudError> {
    write_me_profile_avatar(
        state,
        secrets,
        request.expected_user_id,
        Some(request.avatar_webp_base64),
    )
    .await
}

pub async fn cloud_clear_me_profile_avatar(
    state: &CloudState,
    secrets: &dyn SecretStore,
    request: CloudClearAvatarRequest,
) -> Result<CloudAvatarResult, CloudError> {
    write_me_profile_avatar(state, secrets, request.expected_user_id, None).await
}

/// `cloud_sign_out`：只删除本次退出捕获的凭据；远端失败不阻止清理原会话。
pub async fn cloud_sign_out(
    state: &CloudState,
    secrets: &dyn SecretStore,
) -> Result<CloudSignOutResult, CloudError> {
    let (raw, epoch) = {
        let _guard = account_session_gate()?;
        let epoch = state.account_epoch.fetch_add(1, Ordering::SeqCst) + 1;
        state.revoke_room_leases();
        let raw = secrets
            .resolve(ACCOUNT_SESSION_REF)
            .map_err(|error| CloudError::from_secret_store(&error))?;
        (raw, epoch)
    };
    // 只解析冻结记录；损坏记录也留到带 epoch 的条件清理，不走无世代恢复路径。
    let session = raw
        .as_deref()
        .and_then(|raw| serde_json::from_str::<StoredSession>(raw).ok());
    let mut revoked = false;
    if let Some(session) = session {
        let response = authed_request(
            &state.http,
            reqwest::Method::POST,
            &state.origin,
            SIGN_OUT_PATH,
            &session,
        )
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&serde_json::json!({}))
        .timeout(SHORT_REQUEST_TIMEOUT)
        .send()
        .await;
        revoked = response.map(|r| r.status().is_success()).unwrap_or(false);
    }
    let cleared = if let Some(raw) = raw {
        clear_session_if_current(secrets, &raw, Some((state, epoch)))?
    } else {
        // 空槽退出也有自己的世代，不能把并发登录报告成退出成功。
        let _guard = account_session_gate()?;
        state.account_epoch.load(Ordering::SeqCst) == epoch
            && secrets
                .resolve(ACCOUNT_SESSION_REF)
                .map_err(|error| CloudError::from_secret_store(&error))?
                .is_none()
    };
    if !cleared {
        return Err(CloudError::new(
            CloudErrorCode::StateMismatch,
            "账号会话已变化，旧退出操作未删除当前凭据",
        ));
    }
    Ok(CloudSignOutResult { revoked })
}

/* ── hosted 契约版本兼容（复用 g25eN-vM 规则） ─────────────────────────── */

fn parse_hosted_contract_version(value: &str) -> Option<(u32, u32)> {
    let rest = value.strip_prefix("g25e")?;
    let (family_str, version_str) = rest.split_once("-v")?;
    let family = family_str.parse::<u32>().ok()?;
    let version = version_str.parse::<u32>().ok()?;
    Some((family, version))
}

/// 与 `isHostedDrContractVersionCompatible` 同规则：family 相同且版本差 ≤1。
pub fn is_hosted_contract_compatible(runtime_version: &str, client_version: &str) -> bool {
    match (
        parse_hosted_contract_version(runtime_version),
        parse_hosted_contract_version(client_version),
    ) {
        (Some((rf, rv)), Some((cf, cv))) => rf == cf && rv.abs_diff(cv) <= 1,
        _ => false,
    }
}

/// `dr-readiness` 探测的内部结论。`cloud_online_status` 只把它投影给 UI；
/// `stream_hosted_ai` 在 dispatch 前用它做强制门禁（DESK-094：探测不可达或
/// 契约不兼容时对应在线操作 MUST 停止），调用方不能只靠 UI 先自查。
enum HostedCompatibility {
    /// 传输失败或非 2xx：不可达，不下兼容结论。
    Unreachable,
    /// 可达且服务端声明的契约版本与客户端兼容。
    Ready { contract_version: String },
    /// 可达但声明的契约版本与客户端不兼容。
    Incompatible { contract_version: String },
    /// 可达但未声明 `contractVersion`（或字段不是字符串）：无法确认兼容性，
    /// 所有消费方必须按 fail-closed 处理，不能当作「兼容」。
    VersionUnknown,
}

async fn send_hosted_readiness(
    state: &CloudState,
    session: Option<&StoredSession>,
) -> Result<reqwest::Response, reqwest::Error> {
    let request = match session {
        Some(session) => authed_request(
            &state.http,
            reqwest::Method::GET,
            &state.origin,
            DR_READINESS_PATH,
            session,
        ),
        None => base_request(
            &state.http,
            reqwest::Method::GET,
            &state.origin,
            DR_READINESS_PATH,
        ),
    };

    request.timeout(SHORT_REQUEST_TIMEOUT).send().await
}

async fn read_hosted_compatibility(
    response: reqwest::Response,
) -> Result<HostedCompatibility, reqwest::Error> {
    let payload = response.json::<serde_json::Value>().await?;

    let contract_version = payload
        .get("contractVersion")
        .and_then(|value| value.as_str())
        .map(|value| value.to_string());

    Ok(match contract_version {
        None => HostedCompatibility::VersionUnknown,
        Some(version) if is_hosted_contract_compatible(&version, HOSTED_CONTRACT_VERSION) => {
            HostedCompatibility::Ready {
                contract_version: version,
            }
        }
        Some(version) => HostedCompatibility::Incompatible {
            contract_version: version,
        },
    })
}

async fn probe_hosted_compatibility(
    state: &CloudState,
    session: Option<&StoredSession>,
) -> Result<HostedCompatibility, CloudError> {
    match send_hosted_readiness(state, session).await {
        Ok(response) if response.status().is_success() => read_hosted_compatibility(response)
            .await
            .map_err(|_| CloudError::invalid_response("在线状态探测")),
        _ => Ok(HostedCompatibility::Unreachable),
    }
}

/* ── hosted 生成适配（系统默认 + 受信任预设 BYOK） ─────────────────
 * renderer 只声明 requestId / routeId / body 与互斥的 systemConfig / presetConfig。
 * body.customProvider 与任意 URL/secretRef/apiKey 均拒绝；native 按生成目录解析
 * 预设并同步读取安全凭据，然后仅向固定项目 origin/路由注入 Web 同形载荷。
 * 系统模型仍由服务器裁决；自定义连接不能成为服务器代理。
 */

/// hosted 生成请求 body 序列化后的字节上限（bounded input），按路由区分。
/// free 两路由须容纳附件预算：wire 侧附件正文合计 ≤200k 字符，CJK 文本按
/// UTF-8 最坏 ~4 字节/字符估算约 800KB，外加 prompt 与 JSON 包装余量后
/// 取整 1 MiB——仍是有界输入，不放开成无限。
const HOSTED_BODY_FREE_MAX_BYTES: usize = 1024 * 1024;
/// 升华扁平上行完整原卡 + 问卷 + 叙事历史；1 MiB 可流通卡本身已超过默认预算。
/// 独立给聚合载荷 4 MiB 传输预算，并非声称服务端字段有此限制：JSON 历史
/// 不截断，stream 的 8,000 字符截断也发生在解析后。超限拒绝，不删改业务载荷。
const HOSTED_BODY_SUBLIMATION_MAX_BYTES: usize = 4 * 1024 * 1024;
/// 其余生成路由沿用 256 KiB：问卷/情景回答体量远小于附件场景，
/// 不随 free 的配额自动放宽（G2-r1 分路由预算）。
const HOSTED_BODY_DEFAULT_MAX_BYTES: usize = 256 * 1024;
/// Tavern 附件文本的 JSON 转义与 native 供应商注入共用完整请求预算。
const HOSTED_BODY_TAVERN_MAX_BYTES: usize = 8 * 1024 * 1024;

/// routeId → 请求体字节上限；未列入放宽表的路由一律回落默认值。
/// 与 `fixtures/desktop-cloud.json` 的 `hostedBodyLimits` 同源。
fn hosted_body_max_bytes(route_id: &str) -> usize {
    match route_id {
        HOSTED_ROUTE_TAVERN | HOSTED_ROUTE_TAVERN_STREAM => HOSTED_BODY_TAVERN_MAX_BYTES,
        HOSTED_ROUTE_FREE | HOSTED_ROUTE_FREE_STREAM => HOSTED_BODY_FREE_MAX_BYTES,
        HOSTED_ROUTE_SUBLIMATION | HOSTED_ROUTE_SUBLIMATION_STREAM => {
            HOSTED_BODY_SUBLIMATION_MAX_BYTES
        }
        _ => HOSTED_BODY_DEFAULT_MAX_BYTES,
    }
}
/// `systemConfig.generationOverrides` 序列化后的字节上限：合法覆盖只有
/// `maxOutputTokens`/`temperature`/`thinking` 三个字段，规范化后不过百余字节——
/// 给嵌套余量到 8 KiB，超出即视为非法载荷而非「宽松的透传」。
#[cfg(test)]
const HOSTED_GENERATION_OVERRIDES_MAX_BYTES: usize = 8 * 1024;
/// hosted SSE 单帧上限：帧超过即视为上游协议异常。
const HOSTED_SSE_MAX_FRAME_BYTES: usize = 512 * 1024;
/// hosted SSE 待解析缓冲上限（未闭合残帧不得无限堆积）。
const HOSTED_SSE_MAX_BUFFER_BYTES: usize = 1024 * 1024;
/// 非 SSE 错误响应体的最大读取量。
const HOSTED_ERROR_BODY_MAX_BYTES: usize = 64 * 1024;
/// hosted 非流式 JSON 响应正文上限：生成卡 + aiMeta 包装远小于它。
const HOSTED_JSON_RESPONSE_MAX_BYTES: usize = 4 * 1024 * 1024;
/// 非流式生成的传输总时限：模型生成是秒级到分钟级操作，不能套用
/// SHORT_REQUEST_TIMEOUT；仍保持有界——挂死连接不能永久占用 requestId。
const HOSTED_JSON_REQUEST_TIMEOUT: Duration = Duration::from_secs(300);
/// 要求服务端在 JSON 响应里携带 `{data, aiMeta}` 包装的请求头（与 Web
/// 客户端一致），让非流式结果也能带模型/用量/推理信息。
const HOSTED_AI_META_HEADER: &str = "x-mahoshojo-ai-meta";
const HOSTED_AI_META_VALUE: &str = "1";

/// hosted SSE 事件：名称 + JSON 载荷，与 `HostedGenerationEventSchema` 同形。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostedSseEvent {
    pub event: String,
    pub data: serde_json::Value,
}

/// hosted「使用系统默认配置」通道的非秘密偏好（D5.1-AIP-r1）。
/// 不含任何凭据字段：`providerId`/`apiKey`/`secretRef` 之类由
/// `deny_unknown_fields` 直接拒绝——它们不是可选，是不存在。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudHostedSystemConfig {
    /// 系统通道模型 ID（'default' = 服务器默认顺序）。
    #[serde(default, deserialize_with = "de_optional_non_null")]
    pub model_id: Option<String>,
    /// 逐模型生成覆盖（`UserGenerationOverrides` wire 形状；结构、字段类型、
    /// 范围与大小在 `normalize_hosted_generation_overrides` 独立受检）。
    #[serde(default, deserialize_with = "de_optional_non_null")]
    pub generation_overrides: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudHostedGenerateRequest {
    pub request_id: String,
    pub route_id: String,
    pub body: serde_json::Value,
    /// 显式 `null` 与缺省不同待遇（契约 `.optional()` 只接受缺省）。
    #[serde(default, deserialize_with = "de_optional_non_null")]
    pub system_config: Option<CloudHostedSystemConfig>,
    #[serde(default, deserialize_with = "de_optional_non_null")]
    pub preset_config: Option<CloudHostedPresetConfig>,
}

fn invalid_request(message: impl Into<String>) -> CloudError {
    CloudError::new(CloudErrorCode::InvalidRequest, message)
}

fn normalize_hosted_generation_overrides(
    value: &serde_json::Value,
) -> Result<Option<serde_json::Value>, CloudError> {
    crate::hosted_preset::normalize_hosted_generation_overrides(value)
        .map_err(map_hosted_preset_error)
}

fn map_hosted_preset_error(error: crate::hosted_preset::HostedPresetError) -> CloudError {
    use crate::hosted_preset::HostedPresetError;
    match error {
        HostedPresetError::StorageUnavailable => {
            CloudError::new(CloudErrorCode::StorageUnavailable, "无法读取供应商安全凭据")
        }
        HostedPresetError::CredentialUnavailable => {
            invalid_request("所选供应商的本机 API Key 缺失或不可用，请在连接设置中核对。")
        }
        HostedPresetError::CredentialChanged => {
            invalid_request("所选供应商的 API Key 已变化，请重新发起生成。")
        }
        HostedPresetError::InvalidSelection => {
            invalid_request("服务器 BYOK 供应商、模型或参数不可用")
        }
    }
}

/// ECMAScript String.prototype.trim：BOM 是空白，NEL 不是；长度另以 UTF-16 计。
fn trim_ecmascript(value: &str) -> &str {
    value.trim_matches(|c| {
        matches!(c,
            '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}' |
            '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' |
            '\u{205f}' | '\u{3000}' | '\u{feff}'
        )
    })
}

fn build_hosted_name_body(
    request: &CloudHostedGenerateRequest,
) -> Result<serde_json::Value, CloudError> {
    if request.preset_config.is_some() {
        return Err(invalid_request("名字生成的服务器通道仅支持系统默认配置"));
    }
    if let Some(config) = &request.system_config {
        if config.model_id.as_deref().is_some_and(|id| {
            trim_ecmascript(id) != "default"
                || id.encode_utf16().count() > 256
                || id.chars().any(|c| c <= '\u{001f}' || c == '\u{007f}')
        }) {
            return Err(invalid_request("名字生成不支持选择系统模型"));
        }
        if let Some(value) = &config.generation_overrides {
            if normalize_hosted_generation_overrides(value)?.is_some() {
                return Err(invalid_request("名字生成不支持覆盖服务器生成设置"));
            }
        }
    }
    let body = request
        .body
        .as_object()
        .ok_or_else(|| invalid_request("名字请求必须是 JSON 对象"))?;
    if body.keys().any(|key| key != "name" && key != "language") {
        return Err(invalid_request("名字请求只允许 name 与 language"));
    }
    let name = body
        .get("name")
        .and_then(serde_json::Value::as_str)
        .map(trim_ecmascript)
        .filter(|value| !value.is_empty() && value.encode_utf16().count() <= 300)
        .ok_or_else(|| invalid_request("名字必须为 1 至 300 个 UTF-16 字符"))?;
    let language = match body.get("language") {
        None => "zh-CN",
        Some(value) => value
            .as_str()
            .map(trim_ecmascript)
            .filter(|value| !value.is_empty() && value.encode_utf16().count() <= 32)
            .ok_or_else(|| invalid_request("生成语言无效"))?,
    };
    Ok(serde_json::json!({ "name": name, "language": language }))
}

/// Tavern 的业务字段独立严格受检，必须先于任何凭据读取与 HTTP。
fn build_hosted_tavern_body(value: &serde_json::Value) -> Result<serde_json::Value, CloudError> {
    let body = value
        .as_object()
        .ok_or_else(|| invalid_request("Tavern 请求必须是 JSON 对象"))?;
    if body.keys().any(|key| {
        !matches!(
            key.as_str(),
            "template" | "language" | "sourceName" | "attachments"
        )
    }) {
        return Err(invalid_request("Tavern 请求含未知字段"));
    }
    if !matches!(
        body.get("template").and_then(serde_json::Value::as_str),
        Some("general" | "general-scenario" | "scenario" | "magical-girl" | "canshou")
    ) {
        return Err(invalid_request(
            "Tavern 仅支持 general、general-scenario、scenario、magical-girl 与 canshou 模板",
        ));
    }
    let language = body
        .get("language")
        .and_then(serde_json::Value::as_str)
        .map(trim_ecmascript)
        .filter(|value| !value.is_empty() && value.encode_utf16().count() <= 32)
        .ok_or_else(|| invalid_request("Tavern 生成语言无效"))?;
    if body
        .get("sourceName")
        .and_then(serde_json::Value::as_str)
        .is_none_or(|value| value.encode_utf16().count() > 4096)
    {
        return Err(invalid_request("Tavern sourceName 无效"));
    }
    let attachments = body
        .get("attachments")
        .and_then(serde_json::Value::as_array)
        .filter(|items| items.len() <= 10)
        .ok_or_else(|| invalid_request("Tavern attachments 必须是最多 10 项的数组"))?;
    let mut total_bytes = 0usize;
    for attachment in attachments {
        let item = attachment
            .as_object()
            .ok_or_else(|| invalid_request("Tavern 附件必须是 JSON 对象"))?;
        if item.keys().any(|key| {
            !matches!(
                key.as_str(),
                "name" | "content" | "type" | "size" | "truncated"
            )
        }) {
            return Err(invalid_request("Tavern 附件含未知字段"));
        }
        if !item
            .get("name")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|value| !value.is_empty() && value.encode_utf16().count() <= 200)
        {
            return Err(invalid_request("Tavern 附件 name 无效"));
        }
        let content = item
            .get("content")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| invalid_request("Tavern 附件 content 必须是字符串"))?;
        total_bytes += content.len();
        if total_bytes > 1024 * 1024 {
            return Err(invalid_request("Tavern 附件正文合计超过 1 MiB"));
        }
        if let Some(value) = item.get("type") {
            if value
                .as_str()
                .is_none_or(|value| value.encode_utf16().count() > 200)
            {
                return Err(invalid_request("Tavern 附件 type 无效"));
            }
        }
        if let Some(value) = item.get("size") {
            if !value.as_f64().is_some_and(|value| {
                value.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(&value)
            }) {
                return Err(invalid_request("Tavern 附件 size 必须是非负安全整数"));
            }
        }
        if item
            .get("truncated")
            .is_some_and(|value| !value.is_boolean())
        {
            return Err(invalid_request("Tavern 附件 truncated 必须是布尔值"));
        }
    }
    let mut result = value.clone();
    result["language"] = serde_json::json!(language);
    Ok(result)
}

/// 组装最终请求体：校验业务 body 形态与大小，并按 `systemConfig` 注入
/// 系统通道 `customProvider`（D5.1-AIP-r1，与 Web 载荷同形）。
/// renderer 提供的 body 里出现 `customProvider` 一律拒绝（凭据注入只发生在
/// native 侧，更不允许 renderer 预置）。
fn build_hosted_request_body(
    request: &CloudHostedGenerateRequest,
) -> Result<serde_json::Value, CloudError> {
    if request.system_config.is_some() && request.preset_config.is_some() {
        return Err(invalid_request("systemConfig 与 presetConfig 不可同时指定"));
    }
    let serde_json::Value::Object(body) = &request.body else {
        return Err(invalid_request("生成请求 body 必须是 JSON 对象"));
    };
    if body.contains_key("customProvider") {
        return Err(invalid_request(
            "customProvider 只能由 native 注入，renderer 不得携带",
        ));
    }
    let size = serde_json::to_vec(&request.body)
        .map_err(|_| invalid_request("生成请求 body 无法序列化"))?
        .len();
    if size > hosted_body_max_bytes(&request.route_id) {
        return Err(hosted_body_budget_error(
            &request.route_id,
            "生成请求 body 超出大小上限",
        ));
    }
    if request.route_id == HOSTED_ROUTE_NAME {
        // 必须早于 inject_hosted_preset、load_session 与兼容探测，不能碰凭据后才拒绝。
        return build_hosted_name_body(request);
    }
    let mut result = if matches!(
        request.route_id.as_str(),
        HOSTED_ROUTE_TAVERN | HOSTED_ROUTE_TAVERN_STREAM | HOSTED_ROUTE_RPG
    ) {
        let body = if request.route_id == HOSTED_ROUTE_RPG {
            rpg::build_body(request)?
        } else {
            build_hosted_tavern_body(&request.body)?
        };
        // Invalid preset overrides must not trigger a secret read either.
        if let Some(config) = &request.preset_config {
            if let Some(overrides) = &config.generation_overrides {
                normalize_hosted_generation_overrides(overrides)?;
            }
        }
        body
    } else {
        request.body.clone()
    };
    // 系统通道偏好 → `customProvider:{providerId:'system', modelId, apiKey:''}`。
    // 折叠语义与 Web `buildCustomProviderPayload` 一致：'default' 且无生成
    // 覆盖时不注入（普通系统默认），不给服务器发无意义载荷。
    if let Some(config) = &request.system_config {
        // 契约 `modelId: string.min(1)`：字段缺省 = 服务器默认；显式空串/纯空白
        // 是非法输入，不是「未指定」——按 `trim` 后为空拒绝而非静默折叠。
        let model_id = match config.model_id.as_deref() {
            None => "default",
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err(invalid_request("系统通道模型 ID 无效"));
                }
                trimmed
            }
        };
        // 形状校验（native 独立 fail-closed）：非空短字符串、无控制字符；
        // 是否在系统公开清单内由服务端裁决——目录唯一事实源不在 native。
        if model_id.chars().count() > 256 || model_id.chars().any(|c| c.is_control()) {
            return Err(invalid_request("系统通道模型 ID 无效"));
        }
        // 生成覆盖按 wire 契约严格受检（结构/字段/范围/大小全部由 native
        // 复核）；空对象视同无覆盖（Web hasMeaningfulGenerationOverrides 语义）。
        let overrides = match &config.generation_overrides {
            None => None,
            Some(value) => normalize_hosted_generation_overrides(value)?,
        };
        if model_id != "default" || overrides.is_some() {
            let Some(result_body) = result.as_object_mut() else {
                return Err(invalid_request("生成请求 body 必须是 JSON 对象"));
            };
            let mut custom_provider = serde_json::json!({
                "providerId": "system",
                "modelId": model_id,
                // 系统通道不要求凭据；字段按服务端 strict schema 置空串。
                "apiKey": "",
            });
            if let Some(overrides) = overrides {
                custom_provider["generationOverrides"] = overrides;
            }
            result_body.insert("customProvider".to_string(), custom_provider);
        }
    }
    // 注入后复核：customProvider 会扩大 body，renderer 侧的大小预算只在注入
    // 前成立。最终 HTTP body 的 UTF-8 字节数必须重新对照路由上限，否则
    // oversized systemConfig 能绕过有界输入保证（D5.1-AIP-r1-r1）。
    check_hosted_body_budget(&result, &request.route_id)?;
    Ok(result)
}

fn hosted_body_budget_error(route_id: &str, fallback_message: &str) -> CloudError {
    if matches!(
        route_id,
        HOSTED_ROUTE_SUBLIMATION | HOSTED_ROUTE_SUBLIMATION_STREAM
    ) {
        invalid_request(
            "升华请求体（含原卡、参考与供应商配置）超过 4 MiB，请减少本次引用的历史或问卷后重试",
        )
    } else {
        invalid_request(fallback_message)
    }
}

fn check_hosted_body_budget(body: &serde_json::Value, route_id: &str) -> Result<(), CloudError> {
    let final_size = serde_json::to_vec(body)
        .map_err(|_| invalid_request("生成请求 body 无法序列化"))?
        .len();
    if final_size > hosted_body_max_bytes(route_id) {
        return Err(hosted_body_budget_error(
            route_id,
            "生成请求 body 注入供应商配置后超出大小上限",
        ));
    }
    Ok(())
}

/// 在任何 await 之前捕获凭据；之后的 Key 更换不会改变已经准备的请求。
fn inject_hosted_preset(
    body: &mut serde_json::Value,
    config: Option<&CloudHostedPresetConfig>,
    secrets: &dyn SecretStore,
) -> Result<(), CloudError> {
    let Some(config) = config else { return Ok(()) };
    let prepared =
        crate::hosted_preset::PreparedPreset::validate(config).map_err(map_hosted_preset_error)?;
    let (provider, _guard) = prepared.resolve(secrets).map_err(map_hosted_preset_error)?;
    body["customProvider"] = provider;
    Ok(())
}

/// Arena-only internal reuse of the existing AIP catalog and key injection.
/// Business body and Arena budgets are validated by arena_hosted, not these six routes.
pub(crate) fn arena_provider_config(
    system_config: Option<CloudHostedSystemConfig>,
    preset_config: Option<CloudHostedPresetConfig>,
    secrets: &dyn SecretStore,
) -> Result<Option<serde_json::Value>, CloudError> {
    let request = CloudHostedGenerateRequest {
        request_id: String::new(),
        route_id: HOSTED_ROUTE_DETAILS_STREAM.to_string(),
        body: serde_json::json!({}),
        system_config,
        preset_config,
    };
    let mut body = build_hosted_request_body(&request)?;
    inject_hosted_preset(&mut body, request.preset_config.as_ref(), secrets)?;
    Ok(body
        .as_object_mut()
        .and_then(|body| body.remove("customProvider")))
}

/// 增量 SSE 帧解析器：按 `\n\n` 或 `\r\n\r\n` 切帧，每帧取 `event:`/`data:` 行。
/// 只转发 `HOSTED_EVENT_NAMES` 中的事件名；未知事件按契约忽略，
/// data 非 JSON 的帧跳过（不强行接受未来格式，也不中断整条流）。
/// 缓冲与单帧均有上限：对端不发送帧边界的流不能无限占用内存。
struct HostedSseParser {
    buffer: String,
}

/// 查找最早的帧边界（标准 SSE 允许 `\n\n` 与 `\r\n\r\n` 两种分隔）。
/// 返回 `(帧尾偏移, 分隔符长度)`。
fn find_sse_frame_boundary(buffer: &str) -> Option<(usize, usize)> {
    let lf = buffer.find("\n\n").map(|index| (index, 2));
    let crlf = buffer.find("\r\n\r\n").map(|index| (index, 4));
    match (lf, crlf) {
        (Some(a), Some(b)) => Some(if a.0 <= b.0 { a } else { b }),
        (a, None) => a,
        (None, b) => b,
    }
}

impl HostedSseParser {
    fn new() -> Self {
        Self {
            buffer: String::new(),
        }
    }

    fn push(&mut self, chunk: &str, sink: &mut Vec<HostedSseEvent>) -> Result<(), CloudError> {
        self.buffer.push_str(chunk);
        while let Some((end, delimiter)) = find_sse_frame_boundary(&self.buffer) {
            if end > HOSTED_SSE_MAX_FRAME_BYTES {
                return Err(CloudError::new(
                    CloudErrorCode::InvalidResponse,
                    "生成流单帧超出大小上限",
                ));
            }
            let frame = self.buffer[..end].to_string();
            self.buffer.drain(..end + delimiter);
            let mut event_name = None;
            let mut data_lines: Vec<&str> = Vec::new();
            for line in frame.lines() {
                if let Some(name) = line.strip_prefix("event:") {
                    event_name = Some(name.trim().to_string());
                } else if let Some(data) = line.strip_prefix("data:") {
                    data_lines.push(data.trim_start());
                }
            }
            let Some(name) = event_name else { continue };
            if !HOSTED_EVENT_NAMES.contains(&name.as_str()) {
                continue;
            }
            let data_text = data_lines.join("\n");
            if let Ok(data) = serde_json::from_str::<serde_json::Value>(&data_text) {
                sink.push(HostedSseEvent { event: name, data });
            }
        }
        if self.buffer.len() > HOSTED_SSE_MAX_BUFFER_BYTES {
            return Err(CloudError::new(
                CloudErrorCode::InvalidResponse,
                "生成流缓冲超出大小上限",
            ));
        }
        Ok(())
    }

    /// 流尾可能有一帧没有结尾分隔符的残帧——按同样规则尝试消费。
    fn finish(&mut self, sink: &mut Vec<HostedSseEvent>) -> Result<(), CloudError> {
        if !self.buffer.trim().is_empty() {
            self.buffer.push('\n');
            self.push("\n", sink)?;
        }
        Ok(())
    }
}

fn hosted_error_event(message: &str, code: &str) -> HostedSseEvent {
    HostedSseEvent {
        event: "error".to_string(),
        data: serde_json::json!({
            "ok": false,
            "error": message,
            "code": code,
        }),
    }
}

/// 服务端 `done`/`error` 是流上唯一的两种终态。
/// BYOK 上游错误仅投影固定文案和有界重试秒数，不回显任意 diagnostics。
fn sanitize_hosted_error(mut event: HostedSseEvent, is_byok: bool) -> HostedSseEvent {
    if is_byok && event.event == "error" {
        let retry_after = event
            .data
            .get("retryAfterSeconds")
            .and_then(serde_json::Value::as_u64);
        event.data = serde_json::json!({"ok": false, "code": "server-rejected",
            "error": "供应商生成失败，请检查凭据、模型或稍后重试"});
        if let Some(seconds) = retry_after.filter(|seconds| *seconds <= 86400) {
            event.data["retryAfterSeconds"] = serde_json::json!(seconds);
        }
    }
    event
}

fn is_hosted_terminal_event(event: &HostedSseEvent) -> bool {
    matches!(event.event.as_str(), "done" | "error")
}

/// 有界读取错误响应体：诊断信息不需要完整 body，超限部分直接截断。
async fn read_bounded_text(response: reqwest::Response, max_bytes: usize) -> String {
    use futures_util::StreamExt;
    let mut stream = response.bytes_stream();
    let mut buffer = Vec::new();
    while buffer.len() < max_bytes {
        let Some(chunk) = stream.next().await else {
            break;
        };
        let Ok(chunk) = chunk else { break };
        let remaining = max_bytes - buffer.len();
        buffer.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
    }
    String::from_utf8_lossy(&buffer).to_string()
}

/// hosted 事件汇。与 `ai::EventSink` 同模式：IPC Channel 只是实现之一，
/// 测试用内存 sink 驱动整条流而不需要 Tauri 运行时。
pub(crate) trait HostedEventSink: Sync {
    fn send(&self, event: HostedSseEvent) -> Result<(), ()>;
}

impl HostedEventSink for tauri::ipc::Channel<HostedSseEvent> {
    fn send(&self, event: HostedSseEvent) -> Result<(), ()> {
        tauri::ipc::Channel::send(self, event).map_err(|_| ())
    }
}

/// hosted 生成的公共 dispatch 前导：路由白名单、requestId 形态、body 边界
/// 校验（`customProvider` 注入拒绝 + 大小上限）、会话装载与 DESK-094 契约
/// 兼容门禁。流式与非流式两条命令共用——requestId 在首次 await 前占有，
/// 所有门禁失败都会由调用者释放注册表记录。
///
/// DESK-094 门禁收在 dispatch 本身：任何调用方发起 hosted 生成前都必须先过
/// 契约兼容探测，而不是依赖 UI 自觉先点「检查连通性」。探测只发生在用户主动
/// 开始在线生成时——「主动进入在线能力的请求按该能力独立授权」的边界
///（`DESK-PROD-004` r2 口径）；不可达 / 已声明不兼容 / 未声明版本一律
/// fail-closed，不发送生成请求。
async fn prepare_hosted_dispatch(
    state: &CloudState,
    secrets: &dyn SecretStore,
    request: &CloudHostedGenerateRequest,
    allowed_routes: &[&str],
) -> Result<(serde_json::Value, Option<StoredSession>), CloudError> {
    if !allowed_routes.contains(&request.route_id.as_str()) {
        return Err(invalid_request("未知的 hosted 生成路由"));
    }
    if request.request_id.is_empty() || request.request_id.len() > 128 {
        return Err(invalid_request("requestId 非法"));
    }
    let mut body = build_hosted_request_body(request)?;
    inject_hosted_preset(&mut body, request.preset_config.as_ref(), secrets)?;
    check_hosted_body_budget(&body, &request.route_id)?;
    let session = if request.route_id == HOSTED_ROUTE_RPG {
        rpg::load_account(secrets)
    } else {
        load_session_for(state, secrets)
    }
    .map_err(|error| {
        if matches!(
            request.route_id.as_str(),
            HOSTED_ROUTE_NAME | HOSTED_ROUTE_TAVERN | HOSTED_ROUTE_TAVERN_STREAM | HOSTED_ROUTE_RPG
        ) && error.code == CloudErrorCode::InternalError
        {
            CloudError::new(
                CloudErrorCode::StorageUnavailable,
                "会话状态不可用，生成请求尚未发送",
            )
        } else {
            error
        }
    })?;
    let probe = if request.route_id == HOSTED_ROUTE_RPG {
        rpg::probe(state).await
    } else {
        probe_hosted_compatibility(state, session.as_ref()).await
    };
    let compatibility = match probe {
        Ok(value) => value,
        Err(error)
            if matches!(
                request.route_id.as_str(),
                HOSTED_ROUTE_NAME
                    | HOSTED_ROUTE_TAVERN
                    | HOSTED_ROUTE_TAVERN_STREAM
                    | HOSTED_ROUTE_RPG
            ) && error.code == CloudErrorCode::InvalidResponse =>
        {
            return Err(CloudError::new(
                CloudErrorCode::ProtocolMismatch,
                "服务器兼容性响应无效，在线生成已停止",
            ));
        }
        Err(error) => return Err(error),
    };
    match compatibility {
        HostedCompatibility::Ready { .. } => {}
        HostedCompatibility::Unreachable => {
            return Err(CloudError::new(
                CloudErrorCode::ServerUnavailable,
                "项目服务暂不可达，在线生成已停止",
            ));
        }
        HostedCompatibility::Incompatible { contract_version } => {
            return Err(CloudError::new(
                CloudErrorCode::ProtocolMismatch,
                format!(
                    "服务端契约版本 {contract_version} 与客户端 {HOSTED_CONTRACT_VERSION} 不兼容，请升级客户端"
                ),
            ));
        }
        HostedCompatibility::VersionUnknown => {
            return Err(CloudError::new(
                CloudErrorCode::ProtocolMismatch,
                "服务端未声明 hosted 契约版本，无法确认兼容性，在线生成已停止",
            ));
        }
    }
    Ok((body, session))
}

/// `stream_hosted_ai`：固定路由的 hosted 生成流（系统默认或受信任预设 BYOK）。
///
/// - 会话 cookie 只在已登录时附加（该路由对匿名也按公开规则放行）；
/// - 取消经 `ai::RequestRegistry`，drop 上游连接立即生效；
/// - 单一终态：服务端 `done`/`error` 或传输失败合成的 `error`，之后不再发事件；
///   首个终态到达后立即停止读取上游；EOF 前未见终态是上游协议异常，
///   合成一个 `invalid-response` error 而不是静默按成功结束。
pub async fn stream_hosted_ai(
    state: &CloudState,
    secrets: &dyn SecretStore,
    registry: &crate::ai::RequestRegistry,
    request: CloudHostedGenerateRequest,
    on_event: &dyn HostedEventSink,
) -> Result<(), CloudError> {
    if request.route_id == HOSTED_ROUTE_TAVERN_STREAM {
        return tavern_stream::stream(state, secrets, registry, request, on_event).await;
    }
    // 首次 await 前占有请求身份，兼容探测期间重复点击也不能二次 dispatch。
    let token = registry
        .register(&request.request_id)
        .map_err(|_| CloudError::new(CloudErrorCode::InvalidRequest, "requestId 已在执行中"))?;
    let prepared = prepare_hosted_dispatch(state, secrets, &request, HOSTED_STREAM_ROUTES).await;
    let (body, session) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => {
            registry.finish(&request.request_id);
            return Err(error);
        }
    };

    let emit = |event: HostedSseEvent| on_event.send(event).ok();

    // allowed_routes 门禁已保证 route_id 在表内；unwrap 不会触发。
    let upstream_path = hosted_stream_path(&request.route_id)
        .ok_or_else(|| CloudError::new(CloudErrorCode::InvalidRequest, "未知的 hosted 生成路由"))?;

    let outcome = async {
        // SSE 模式由 `?format=sse` 选定（与 Web 各问卷页一致），
        // query 作为固定路由的一部分，不由 renderer 提供。
        let path = format!("{upstream_path}?format=sse");
        let builder = match &session {
            Some(session) => authed_request(
                &state.http,
                reqwest::Method::POST,
                &state.origin,
                &path,
                session,
            ),
            None => base_request(&state.http, reqwest::Method::POST, &state.origin, &path),
        };
        // `?format=sse` 是主选择器；Accept 是服务端识别的第二信号（与 Web 客户端一致）。
        let request_builder = builder
            .header(reqwest::header::ACCEPT, "text/event-stream")
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(serde_json::to_vec(&body).map_err(|_| {
                CloudError::new(CloudErrorCode::InternalError, "生成请求序列化失败")
            })?);

        let response = tokio::select! {
            biased;
            _ = token.cancelled() => {
                emit(HostedSseEvent {
                    event: "error".to_string(),
                    data: serde_json::json!({"ok": false, "error": "已取消", "code": "cancelled"}),
                });
                return Ok(());
            }
            result = request_builder.send() => result,
        };

        let response = match response {
            Ok(response) => response,
            Err(error) => {
                emit(hosted_error_event(
                    &format!("生成请求发送失败：{error}"),
                    "network-error",
                ));
                return Ok(());
            }
        };

        let status = response.status();
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_string();
        if !status.is_success() || !content_type.contains("text/event-stream") {
            // 错误 body 只用于诊断信息提取，读取必须有界——异常响应不得撑爆内存。
            let text = tokio::select! {
                biased;
                _ = token.cancelled() => {
                    emit(hosted_error_event("已取消", "cancelled"));
                    return Ok(());
                }
                text = read_bounded_text(response, HOSTED_ERROR_BODY_MAX_BYTES) => text,
            };
            let message = serde_json::from_str::<serde_json::Value>(&text)
                .ok()
                .and_then(|value| {
                    value
                        .get("error")
                        .and_then(|error| error.as_str())
                        .map(|s| s.to_string())
                })
                .unwrap_or_else(|| format!("生成服务拒绝请求（HTTP {status}）"));
            let message = if request.preset_config.is_some() {
                "供应商生成失败，请检查凭据、模型或稍后重试"
            } else {
                &message
            };
            emit(hosted_error_event(message, "server-rejected"));
            return Ok(());
        }

        let mut parser = HostedSseParser::new();
        let mut decoder = crate::ai::Utf8StreamDecoder::default();
        let mut stream = response.bytes_stream();
        use futures_util::StreamExt;

        // 终态机：Streaming → Done | Error。首个 done/error 到达即终态——
        // 直接返回（不落入 EOF 残帧处理），后续帧不再转发，上游连接随 body drop 关闭。
        loop {
            let next = tokio::select! {
                biased;
                _ = token.cancelled() => {
                    // 取消即终态：合成 error，服务端不会再收到后续读取（drop body）。
                    emit(hosted_error_event("已取消", "cancelled"));
                    return Ok(());
                }
                item = stream.next() => item,
            };
            let Some(chunk_result) = next else { break };
            let chunk = match chunk_result {
                Ok(chunk) => chunk,
                Err(error) => {
                    emit(hosted_error_event(
                        &format!("流读取中断：{error}"),
                        "network-error",
                    ));
                    return Ok(());
                }
            };
            let text = match decoder.push(&chunk) {
                Ok(text) => text,
                Err(_) => {
                    emit(hosted_error_event("流包含非法 UTF-8", "invalid-response"));
                    return Ok(());
                }
            };
            let mut events = Vec::new();
            if let Err(error) = parser.push(&text, &mut events) {
                emit(hosted_error_event(&error.message, "invalid-response"));
                return Ok(());
            }
            for event in events {
                let event = sanitize_hosted_error(event, request.preset_config.is_some());
                let terminal = is_hosted_terminal_event(&event);
                if emit(event).is_none() {
                    // renderer 已断开：视同取消，中止上游。
                    return Ok(());
                }
                if terminal {
                    return Ok(());
                }
            }
        }

        if decoder.finish().is_err() {
            emit(hosted_error_event(
                "流以不完整 UTF-8 结束",
                "invalid-response",
            ));
            return Ok(());
        }
        let mut events = Vec::new();
        if parser.finish(&mut events).is_err() {
            emit(hosted_error_event(
                "生成流残帧超出大小上限",
                "invalid-response",
            ));
            return Ok(());
        }
        // 终态检查只覆盖正常 EOF 路径（上面遇到终态已提前退出循环）。
        let mut terminal_seen = false;
        for event in events {
            let event = sanitize_hosted_error(event, request.preset_config.is_some());
            terminal_seen |= is_hosted_terminal_event(&event);
            if emit(event).is_none() {
                return Ok(());
            }
        }
        if !terminal_seen {
            // 服务端协议保证 done/error 关闭流；EOF 前没有终态是可诊断的上游异常，
            // 合成 error 让 UI 能收敛——不合成假 done 冒充成功。
            emit(hosted_error_event(
                "生成流未送达终态事件",
                "invalid-response",
            ));
        }
        Ok(())
    }
    .await;

    registry.finish(&request.request_id);
    outcome
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudHostedJsonResponse {
    pub status: u16,
    pub body: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_seconds: Option<u32>,
}

/// `hosted_ai_request`：hosted 非流式 JSON 生成（D5.1a，`/details` 双执行的
/// 服务器端非流式通路）。与 `stream_hosted_ai` 同一边界：固定 origin/路由、
/// 凭据字段 IPC 层拒绝、`customProvider` 注入拒绝、DESK-094 门禁、
/// RequestRegistry 取消。
///
/// 差别只在传输形态：请求/响应代替 SSE。native 返回「HTTP 状态 + JSON 正文」
/// 透传——`{data, aiMeta}` 解包、`{error, retryAfterSeconds}` 诊断与签名结果
/// 识别都在 renderer 适配层完成。2xx 必须给出 JSON 正文（否则视为协议异常）；
/// 非 2xx 允许非 JSON 错误页（网关 524 HTML 等），此时 body 投影为 null，
/// HTTP status 本身就是诊断信号，绝不合成业务成功。
///
/// `x-mahoshojo-ai-meta: 1` 请求头与 Web 客户端一致：服务端据此回
/// `{data, aiMeta}` 包装，使非流式结果也能携带模型/用量/推理信息。
pub async fn hosted_ai_request(
    state: &CloudState,
    secrets: &dyn SecretStore,
    registry: &crate::ai::RequestRegistry,
    request: CloudHostedGenerateRequest,
) -> Result<CloudHostedJsonResponse, CloudError> {
    // 首次 await 前占有请求身份，兼容探测期间重复点击也不能二次 dispatch。
    let token = registry
        .register(&request.request_id)
        .map_err(|_| CloudError::new(CloudErrorCode::InvalidRequest, "requestId 已在执行中"))?;
    let epoch = state.account_epoch.load(Ordering::SeqCst);
    let prepared = prepare_hosted_dispatch(state, secrets, &request, HOSTED_JSON_ROUTES).await;
    let (body, session) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => {
            registry.finish(&request.request_id);
            return Err(error);
        }
    };

    // allowed_routes 门禁已保证 route_id 在表内；unwrap 不会触发。
    let upstream_path = hosted_json_path(&request.route_id)
        .ok_or_else(|| CloudError::new(CloudErrorCode::InvalidRequest, "未知的 hosted 生成路由"))?;

    let outcome = async {
        // 这里只证明 send future 尚未构造；下面 select 的取消仍可能已派发。
        if token.is_cancelled() {
            return Err(CloudError::new(CloudErrorCode::CancelledBeforeDispatch, "已取消，生成请求尚未发送"));
        }
        let builder = match &session {
            _ if request.route_id == HOSTED_ROUTE_RPG => {
                rpg::generation_request(state, secrets, session.as_ref(), epoch).await?
            }
            Some(session) => authed_request(
                &state.http,
                reqwest::Method::POST,
                &state.origin,
                upstream_path,
                session,
            ),
            None => base_request(
                &state.http,
                reqwest::Method::POST,
                &state.origin,
                upstream_path,
            ),
        };
        let request_builder = builder
            .header(HOSTED_AI_META_HEADER, HOSTED_AI_META_VALUE)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(serde_json::to_vec(&body).map_err(|_| {
                CloudError::new(CloudErrorCode::InternalError, "生成请求序列化失败")
            })?);

        let response = tokio::select! {
            biased;
            _ = token.cancelled() => {
                return Err(CloudError::new(CloudErrorCode::Cancelled, "已取消"));
            }
            result = request_builder
                .timeout(HOSTED_JSON_REQUEST_TIMEOUT)
                .send() => result,
        };
        let response = response.map_err(|error| CloudError::network("生成请求", &error))?;

        let status = response.status().as_u16();
        let retry_after_seconds = (status == 429).then(|| response.headers()
            .get(reqwest::header::RETRY_AFTER).and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<u32>().ok()).filter(|seconds| *seconds > 0)).flatten();
        let body = if request.preset_config.is_some() && !(200..300).contains(&status) {
            // 不转发可能包含上游凭据的原始失败正文。HTTP 状态仍供错误/限速分类。
            serde_json::json!({"error": "供应商生成失败，请检查凭据、模型或稍后重试"})
        } else if (200..300).contains(&status) {
            tokio::select! {
                biased;
                _ = token.cancelled() => {
                    return Err(CloudError::new(CloudErrorCode::Cancelled, "已取消"));
                }
                body = read_bounded_json(response, "生成请求", HOSTED_JSON_RESPONSE_MAX_BYTES) => body?,
            }
        } else {
            let text = tokio::select! {
                biased;
                _ = token.cancelled() => {
                    return Err(CloudError::new(CloudErrorCode::Cancelled, "已取消"));
                }
                text = read_bounded_text(response, if request.route_id == HOSTED_ROUTE_TAVERN { HOSTED_ERROR_BODY_MAX_BYTES } else { HOSTED_JSON_RESPONSE_MAX_BYTES }) => text,
            };
            serde_json::from_str::<serde_json::Value>(&text).unwrap_or(serde_json::Value::Null)
        };
        Ok(CloudHostedJsonResponse { status, body, retry_after_seconds })
    }
    .await;

    registry.finish(&request.request_id);
    outcome
}

/* ── 固定路由窄请求通道（数据卡库 D5.0e、消息中心 D5.1d-1） ────────────────
 *
 * 数据卡列表/详情/收藏/标签/统计与消息摘要/列表/已读都是「窄 HTTP + JSON 正文」
 * 的服务端 API。它们共用同一条边界：renderer 只给 `routeId` + `query` +
 * `body`；method、path、会话 cookie 全部由这里的固定路由表注入。白名单之外
 * 的标识在 IPC 反序列化（枚举拒绝）与查表两处都失败；renderer 没有携带
 * URL、header 或凭据字段的通道。
 */

/// 卡库响应正文上限；仅所属回收站单卡详情另有转义预算。
const CARD_LIBRARY_RESPONSE_MAX_BYTES: usize = 4 * 1024 * 1024;
/// 1 MiB 正文在 JSON string 内最坏可膨胀六倍，仅固定详情允许此传输预算。
const RECYCLE_DETAIL_RESPONSE_MAX_BYTES: usize = 8 * 1024 * 1024;
const RECYCLE_CARD_DATA_MAX_BYTES: usize = 1024 * 1024;
/// 请求 body 传输上限：服务端的产品级正文限制是 `MAX_DATA_CARD_BYTES`（1 MiB，
/// 权威校验在服务端）。这里是 transport 上限——JSON 包装（type/name/description/
/// isPublic + 转义开销）叠在 1 MiB 正文之上，取 ~2 MiB 既不放行明显畸形载荷，
/// 也不会把服务端仍在受理的边界请求拦在 IPC 层（D5.0e-r1）。
const CARD_LIBRARY_BODY_MAX_BYTES: usize = 2 * 1024 * 1024;
/// 消息列表单页 ≤50 条、每条仅标题/正文投影；摘要/已读响应更小——1 MiB 宽余。
const MESSAGES_RESPONSE_MAX_BYTES: usize = 1024 * 1024;
/// `messages.read` 只携带少量 `user:*` id；`read-all` 无业务正文。
const MESSAGES_BODY_MAX_BYTES: usize = 64 * 1024;
const CLOUD_ROUTE_QUERY_MAX_PAIRS: usize = 32;
const CLOUD_ROUTE_QUERY_KEY_MAX: usize = 64;
const CLOUD_ROUTE_QUERY_VALUE_MAX: usize = 1024;

/// 路由的凭据语义：
/// - `Required`：无已存会话即 `not-authenticated` fail-closed（「我的」「收藏」
///   「卡组」「创建」「消息摘要/已读」入口）；服务端明确回 401 时按会话被拒
///   处理（旧读取清本地凭据；fenced/创建请求只报告，避免误删新会话）；
/// - `Optional`：有会话附带、没有则匿名（标签/统计上报/全站消息等）；
/// - `Anonymous`：公开卡列表与详情无需接触本机账号凭据。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CloudRouteAuth {
    Required,
    Optional,
    Anonymous,
}

struct CloudRoute {
    id: &'static str,
    method: reqwest::Method,
    path: &'static str,
    auth: CloudRouteAuth,
}

// 与 `packages/contracts/fixtures/desktop-cloud.json` 的 `cardLibrary.routes`
// 同源对拍：任一侧改动未同步，fixture 测试必须失败（DESK-033 同款漂移防护）。
const CARD_LIBRARY_ROUTES: &[CloudRoute] = &[
    CloudRoute {
        id: "user-capacity.query",
        method: reqwest::Method::GET,
        path: "/api/user-capacity",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.query",
        method: reqwest::Method::GET,
        path: "/api/data-cards",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.create",
        method: reqwest::Method::POST,
        path: "/api/data-cards/create-owned",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.replace-target.query",
        method: reqwest::Method::GET,
        path: "/api/data-cards/replace-owned",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.replace",
        method: reqwest::Method::PUT,
        path: "/api/data-cards/replace-owned",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.metadata",
        method: reqwest::Method::PUT,
        path: "/api/data-cards/metadata-owned",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.recycle.query",
        method: reqwest::Method::GET,
        path: "/api/data-cards/recycle-owned",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.recycle-detail.query",
        method: reqwest::Method::GET,
        path: "/api/data-cards/recycle-owned/detail",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.delete-preview.query",
        method: reqwest::Method::GET,
        path: "/api/data-cards/delete-preview-owned",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.soft-delete",
        method: reqwest::Method::POST,
        path: "/api/data-cards/soft-delete-owned",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.purge-active",
        method: reqwest::Method::POST,
        path: "/api/data-cards/purge-active-owned",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.restore",
        method: reqwest::Method::POST,
        path: "/api/data-cards/restore-owned",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "data-cards.purge-recycle",
        method: reqwest::Method::POST,
        path: "/api/data-cards/purge-recycle-owned",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "favorites.query",
        method: reqwest::Method::GET,
        path: "/api/favorites",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "favorites.add",
        method: reqwest::Method::POST,
        path: "/api/favorites",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "favorites.remove",
        method: reqwest::Method::DELETE,
        path: "/api/favorites",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "decks.query",
        method: reqwest::Method::GET,
        path: "/api/decks",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "deck-cards.query",
        method: reqwest::Method::GET,
        path: "/api/deck-cards",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "public-data-cards.query",
        method: reqwest::Method::GET,
        path: "/api/public-data-cards",
        auth: CloudRouteAuth::Anonymous,
    },
    CloudRoute {
        id: "random-public-card.query",
        method: reqwest::Method::GET,
        path: "/api/random-public-card",
        auth: CloudRouteAuth::Optional,
    },
    CloudRoute {
        id: "tags.query",
        method: reqwest::Method::GET,
        path: "/api/tags",
        auth: CloudRouteAuth::Optional,
    },
    CloudRoute {
        id: "data-card-stats.report",
        method: reqwest::Method::POST,
        path: "/api/data-card-stats",
        auth: CloudRouteAuth::Optional,
    },
    CloudRoute {
        id: "data-card-meta-batch.query",
        method: reqwest::Method::POST,
        path: "/api/data-card-meta-batch",
        auth: CloudRouteAuth::Optional,
    },
    CloudRoute {
        id: "badges-batch.query",
        method: reqwest::Method::POST,
        path: "/api/badges/batch",
        auth: CloudRouteAuth::Optional,
    },
];

// 与 `packages/contracts/fixtures/desktop-cloud.json` 的 `messages.routes`
// 同源对拍（D5.1d-1）。
const MESSAGES_ROUTES: &[CloudRoute] = &[
    CloudRoute {
        id: "messages.summary",
        method: reqwest::Method::GET,
        path: "/api/messages/summary",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "messages.list",
        method: reqwest::Method::GET,
        path: "/api/messages",
        auth: CloudRouteAuth::Optional,
    },
    CloudRoute {
        id: "messages.read",
        method: reqwest::Method::POST,
        path: "/api/messages/read",
        auth: CloudRouteAuth::Required,
    },
    CloudRoute {
        id: "messages.read-all",
        method: reqwest::Method::POST,
        path: "/api/messages/read-all",
        auth: CloudRouteAuth::Required,
    },
];

fn lookup_cloud_route(
    routes: &'static [CloudRoute],
    route_id: &str,
) -> Option<&'static CloudRoute> {
    routes.iter().find(|route| route.id == route_id)
}

/// 窄路由 IPC 输入：`routeId` 枚举 + `query`/`body` 业务参数。
/// `deny_unknown_fields` 拒绝 renderer 携带 URL/path/header/凭据字段的任何尝试。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloudRouteRequest {
    pub route_id: String,
    /// 旧读取兼容可选；安全写入及所属卡预览必须由 caller 冻结账号后提供。
    #[serde(default, deserialize_with = "deserialize_expected_user_id")]
    pub expected_user_id: Option<u64>,
    #[serde(default, deserialize_with = "deserialize_cloud_query")]
    pub query: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default, deserialize_with = "deserialize_present_body")]
    pub body: Option<serde_json::Value>,
}

fn deserialize_present_body<'de, D>(deserializer: D) -> Result<Option<serde_json::Value>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    // 显式 null 也是携带请求体；GET 的禁 body 边界不能被 Option 吞掉。
    serde_json::Value::deserialize(deserializer).map(Some)
}

fn deserialize_cloud_query<'de, D>(
    deserializer: D,
) -> Result<Option<std::collections::BTreeMap<String, String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    // TS optional() 接受缺省但拒绝显式 null，保留字段是否被携带的边界。
    std::collections::BTreeMap::deserialize(deserializer).map(Some)
}

fn deserialize_expected_user_id<'de, D>(deserializer: D) -> Result<Option<u64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    // JSON 的 7 和 7.0 在 JS/Zod 中均为安全整数，不能以 Rust 整数词法误拒。
    let number = serde_json::Number::deserialize(deserializer)?;
    let id = number
        .as_f64()
        .ok_or_else(|| serde::de::Error::custom("invalid expectedUserId"))?;
    if id <= 0.0 || id > MAX_SAFE_USER_ID as f64 || id.fract() != 0.0 {
        return Err(serde::de::Error::custom("invalid expectedUserId"));
    }
    Ok(Some(id as u64))
}

/// 窄路由 IPC 输出：「HTTP 状态 + JSON 正文」透传；业务校验在 renderer 适配层。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudRouteResponse {
    pub status: u16,
    pub body: serde_json::Value,
    /// D5.1-K1：本次响应与公开持久缓存的关系。只有固定公开路由
    /// （`public-data-cards.query`）会携带；其它路由不输出该字段。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache: Option<crate::public_cache::CacheOutcome>,
}

/// 有界读取响应正文并解析为 JSON。空正文按 `null` 处理（204/HEAD 兼容）；
/// 超限或非 JSON 都是「响应无法识别」而不是「业务失败」。
async fn read_bounded_json(
    response: reqwest::Response,
    context: &str,
    max_bytes: usize,
) -> Result<serde_json::Value, CloudError> {
    use futures_util::StreamExt;

    let mut stream = response.bytes_stream();
    let mut buffer = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| CloudError::network(context, &error))?;
        if buffer.len() + chunk.len() > max_bytes {
            return Err(CloudError::new(
                CloudErrorCode::InvalidResponse,
                format!("{context} 响应正文超出大小上限"),
            ));
        }
        buffer.extend_from_slice(&chunk);
    }
    if buffer.iter().all(|byte| byte.is_ascii_whitespace()) {
        return Ok(serde_json::Value::Null);
    }
    serde_json::from_slice(&buffer).map_err(|_| CloudError::invalid_response(context))
}

/// 所属卡写入只走受服务端账号围栏保护的固定入口；不兼容降级旧写接口。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OwnedCardOperation {
    Create,
    ReplacementTarget,
    Replace,
    Metadata,
    RecyclePage,
    RecycleDetail,
    DeletePreview,
    SoftDelete,
    PurgeActive,
    PurgeRecycle,
    Restore,
}

fn owned_card_operation(route_id: &str) -> Option<OwnedCardOperation> {
    match route_id {
        "data-cards.create" => Some(OwnedCardOperation::Create),
        "data-cards.replace-target.query" => Some(OwnedCardOperation::ReplacementTarget),
        "data-cards.replace" => Some(OwnedCardOperation::Replace),
        "data-cards.metadata" => Some(OwnedCardOperation::Metadata),
        "data-cards.recycle.query" => Some(OwnedCardOperation::RecyclePage),
        "data-cards.recycle-detail.query" => Some(OwnedCardOperation::RecycleDetail),
        "data-cards.delete-preview.query" => Some(OwnedCardOperation::DeletePreview),
        "data-cards.soft-delete" => Some(OwnedCardOperation::SoftDelete),
        "data-cards.purge-active" => Some(OwnedCardOperation::PurgeActive),
        "data-cards.purge-recycle" => Some(OwnedCardOperation::PurgeRecycle),
        "data-cards.restore" => Some(OwnedCardOperation::Restore),
        _ => None,
    }
}

/// 镜像 Zod string.trim() 的 ECMAScript 空白集合；Rust trim() 会额外吞掉
/// U+0085，却不移除 U+FEFF，不能用于跨运行时 ID/名称正规化。
fn trim_card_id(value: &str) -> &str {
    value.trim_matches(|c: char| {
        matches!(c,
            '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}' |
            '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' |
            '\u{205f}' | '\u{3000}' | '\u{feff}'
        )
    })
}

fn valid_card_id(value: &serde_json::Value) -> bool {
    value.as_str().is_some_and(|id| {
        let id = trim_card_id(id);
        !id.is_empty() && id.encode_utf16().count() <= 200
    })
}

fn valid_card_type(value: &serde_json::Value) -> bool {
    matches!(
        value.as_str(),
        Some("character" | "scenario" | "history" | "questionnaire")
    )
}

fn valid_replacement_version(value: &serde_json::Value) -> bool {
    value.as_str().is_some_and(|version| {
        version.len() == 64
            && version
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

/// 仅在已读出且核对本次 session 后调用。嵌套 owner 不能改写可信快照；若
/// renderer 为兼容共同 DTO 携带同名字段，仅接受与外层及 session 相同的值。
fn prepare_owned_card_request(
    request: &mut CloudRouteRequest,
    operation: OwnedCardOperation,
    owner: u64,
) -> Result<(), CloudError> {
    if request.expected_user_id != Some(owner) || owner == 0 || owner > MAX_SAFE_USER_ID {
        return Err(invalid_request("云端写入必须冻结有效的所属账号"));
    }
    if matches!(
        operation,
        OwnedCardOperation::RecyclePage | OwnedCardOperation::RecycleDetail
    ) {
        return prepare_recycle_request(request, operation, owner);
    }
    if operation == OwnedCardOperation::Restore {
        if request.query.is_some() {
            return Err(invalid_request("恢复不允许查询参数"));
        }
        let body = request
            .body
            .as_ref()
            .and_then(serde_json::Value::as_object)
            .ok_or_else(|| invalid_request("恢复缺少 JSON 对象请求体"))?;
        if body.len() != 3
            || body
                .keys()
                .any(|key| !matches!(key.as_str(), "expectedUserId" | "id" | "version"))
            || body
                .get("expectedUserId")
                .and_then(serde_json::Value::as_f64)
                != Some(owner as f64)
            || !body.get("id").is_some_and(valid_deletion_id)
            || !body.get("version").is_some_and(valid_replacement_version)
        {
            return Err(invalid_request("恢复只接受冻结账号、明确 ID 和版本"));
        }
        return Ok(());
    }
    if is_deletion_operation(operation) {
        return prepare_deletion_request(request, operation, owner);
    }
    if operation == OwnedCardOperation::ReplacementTarget {
        if request.body.is_some() {
            return Err(invalid_request("目标查询不允许携带请求体"));
        }
        let query = request
            .query
            .as_mut()
            .ok_or_else(|| invalid_request("缺少替换目标 ID"))?;
        if query
            .keys()
            .any(|key| key != "id" && key != "expectedUserId")
            || query
                .get("expectedUserId")
                .is_some_and(|value| value != &owner.to_string())
        {
            return Err(invalid_request("替换目标查询参数无效"));
        }
        let id = trim_card_id(
            query
                .get("id")
                .ok_or_else(|| invalid_request("缺少替换目标 ID"))?,
        )
        .to_owned();
        if !valid_card_id(&serde_json::Value::String(id.clone())) {
            return Err(invalid_request("替换目标 ID 无效"));
        }
        query.insert("id".into(), id);
        query.insert("expectedUserId".into(), owner.to_string());
        return Ok(());
    }
    if (operation == OwnedCardOperation::Metadata && request.query.is_some())
        || request
            .query
            .as_ref()
            .is_some_and(|query| !query.is_empty())
    {
        return Err(invalid_request("云端写入不允许额外查询参数"));
    }
    let body = request
        .body
        .as_mut()
        .and_then(serde_json::Value::as_object_mut)
        .ok_or_else(|| invalid_request("云端写入缺少 JSON 对象请求体"))?;
    if body
        .get("expectedUserId")
        .is_some_and(|value| value.as_f64() != Some(owner as f64))
    {
        return Err(invalid_request("请求体所属账号与冻结账号不符"));
    }
    if operation == OwnedCardOperation::Replace {
        if body.keys().any(|key| {
            !matches!(
                key.as_str(),
                "id" | "type" | "expectedVersion" | "data" | "expectedUserId"
            )
        }) || !body.get("id").is_some_and(valid_card_id)
            || !body.get("type").is_some_and(valid_card_type)
            || !body
                .get("expectedVersion")
                .is_some_and(valid_replacement_version)
            || !body.contains_key("data")
        {
            return Err(invalid_request("替换只允许目标 ID、类型、版本和正文"));
        }
        let id = trim_card_id(body["id"].as_str().expect("validated id")).to_owned();
        body.insert("id".into(), serde_json::Value::String(id));
    }
    if operation == OwnedCardOperation::Metadata {
        if body.keys().any(|key| {
            !matches!(
                key.as_str(),
                "id" | "expectedVersion" | "name" | "description" | "isPublic" | "expectedUserId"
            )
        }) || !body.get("id").is_some_and(valid_card_id)
            || !body
                .get("expectedVersion")
                .is_some_and(valid_replacement_version)
            || !body
                .get("name")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|name| (1..=20).contains(&trim_card_id(name).encode_utf16().count()))
            || body
                .get("description")
                .and_then(serde_json::Value::as_str)
                .is_none_or(|description| description.encode_utf16().count() > 300)
            || !body
                .get("isPublic")
                .and_then(serde_json::Value::as_f64)
                .is_some_and(|visibility| [-1.0, 0.0, 1.0].contains(&visibility))
        {
            return Err(invalid_request(
                "元数据编辑只允许目标 ID、版本、名称、描述和可见性",
            ));
        }
        for field in ["id", "name"] {
            let value = trim_card_id(body[field].as_str().expect("validated string")).to_owned();
            body.insert(field.into(), serde_json::Value::String(value));
        }
    }
    body.insert("expectedUserId".into(), serde_json::Value::from(owner));
    Ok(())
}

const OWNED_DELETE_TARGET_LIMIT: usize = 16;

fn is_deletion_operation(operation: OwnedCardOperation) -> bool {
    matches!(
        operation,
        OwnedCardOperation::DeletePreview
            | OwnedCardOperation::SoftDelete
            | OwnedCardOperation::PurgeActive
            | OwnedCardOperation::PurgeRecycle
    )
}

// 删除快照中的 ID 不做 trim：只能删除用户确认的原始标识。
fn valid_deletion_id(value: &serde_json::Value) -> bool {
    value
        .as_str()
        .is_some_and(|id| (1..=200).contains(&id.encode_utf16().count()))
}

fn valid_deletion_reference(value: &serde_json::Value) -> bool {
    value.as_object().is_some_and(|object| {
        object
            .keys()
            .all(|key| matches!(key.as_str(), "id" | "version"))
    }) && valid_deletion_id(&value["id"])
        && valid_replacement_version(&value["version"])
}

fn prepare_deletion_request(
    request: &mut CloudRouteRequest,
    operation: OwnedCardOperation,
    owner: u64,
) -> Result<(), CloudError> {
    if operation == OwnedCardOperation::DeletePreview {
        if request.body.is_some() {
            return Err(invalid_request("删除预览不允许携带请求体"));
        }
        let query = request
            .query
            .as_mut()
            .ok_or_else(|| invalid_request("删除预览缺少 scope"))?;
        if query
            .keys()
            .any(|key| !matches!(key.as_str(), "id" | "scope" | "expectedUserId"))
            || !matches!(
                query.get("scope").map(String::as_str),
                Some("active" | "recycle")
            )
            || (query.get("scope").is_some_and(|scope| scope == "active")
                && !query.contains_key("id"))
            || query
                .get("id")
                .is_some_and(|id| !valid_deletion_id(&serde_json::Value::String(id.clone())))
            || query
                .get("expectedUserId")
                .is_some_and(|value| value != &owner.to_string())
        {
            return Err(invalid_request("删除预览只允许冻结账号、scope 和明确 ID"));
        }
        query.insert("expectedUserId".into(), owner.to_string());
        return Ok(());
    }
    if request.query.is_some() {
        return Err(invalid_request("确认式删除不允许查询参数"));
    }
    let body = request
        .body
        .as_mut()
        .and_then(serde_json::Value::as_object_mut)
        .ok_or_else(|| invalid_request("确认式删除缺少 JSON 对象请求体"))?;
    if body
        .get("expectedUserId")
        .is_some_and(|value| value.as_f64() != Some(owner as f64))
    {
        return Err(invalid_request("请求体所属账号与冻结账号不符"));
    }
    if operation == OwnedCardOperation::PurgeRecycle {
        if body.keys().any(|key| {
            !matches!(
                key.as_str(),
                "expectedUserId" | "targets" | "continuationTarget"
            )
        }) || !body
            .get("targets")
            .and_then(serde_json::Value::as_array)
            .is_some_and(|targets| {
                (1..=OWNED_DELETE_TARGET_LIMIT).contains(&targets.len())
                    && targets.iter().all(valid_deletion_reference)
                    && targets
                        .iter()
                        .filter_map(|target| target["id"].as_str())
                        .collect::<std::collections::BTreeSet<_>>()
                        .len()
                        == targets.len()
            })
            || body
                .get("continuationTarget")
                .is_some_and(|target| !valid_deletion_reference(target))
        {
            return Err(invalid_request("回收站永久删除只接受唯一、明确的目标快照"));
        }
    } else if body
        .keys()
        .any(|key| !matches!(key.as_str(), "expectedUserId" | "id" | "version"))
        || !body.get("id").is_some_and(valid_deletion_id)
        || !body.get("version").is_some_and(valid_replacement_version)
    {
        return Err(invalid_request("活动卡删除只接受明确的 ID 和版本"));
    }
    body.insert("expectedUserId".into(), serde_json::Value::from(owner));
    Ok(())
}

fn valid_deletion_response(
    request: &CloudRouteRequest,
    operation: OwnedCardOperation,
    body: &serde_json::Value,
) -> bool {
    let Some(envelope) = body.as_object() else {
        return false;
    };
    if body["deleteProtocolVersion"].as_f64() != Some(1.0)
        || envelope.keys().any(|key| {
            !matches!(
                key.as_str(),
                "success"
                    | "accountFenceVersion"
                    | "ownerUserId"
                    | "deleteProtocolVersion"
                    | "operation"
            ) && match operation {
                OwnedCardOperation::DeletePreview => {
                    !matches!(key.as_str(), "targets" | "total" | "recycleLimit")
                }
                OwnedCardOperation::PurgeRecycle => key != "ids",
                _ => key != "id",
            }
        })
    {
        return false;
    }
    if operation == OwnedCardOperation::DeletePreview {
        let Some(query) = request.query.as_ref() else {
            return false;
        };
        let expected_operation = match query.get("scope").map(String::as_str) {
            Some("active") => "preview-active",
            Some("recycle") => "preview-recycle",
            _ => return false,
        };
        let Some(targets) = body["targets"].as_array() else {
            return false;
        };
        return body["operation"] == expected_operation
            && targets.len() <= OWNED_DELETE_TARGET_LIMIT
            && body["total"].as_f64() == Some(targets.len() as f64)
            && nonnegative_safe_integer(&body["recycleLimit"])
            && targets.iter().all(|target| {
                target.as_object().is_some_and(|object| {
                    object.keys().all(|key| {
                        matches!(
                            key.as_str(),
                            "id" | "version" | "type" | "name" | "description"
                        )
                    })
                }) && valid_deletion_id(&target["id"])
                    && valid_replacement_version(&target["version"])
                    && valid_card_type(&target["type"])
                    && target["name"].is_string()
                    && target
                        .get("description")
                        .is_some_and(|value| value.is_null() || value.is_string())
            })
            && targets
                .iter()
                .filter_map(|target| target["id"].as_str())
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                == targets.len()
            && query.get("id").is_none_or(|id| {
                targets.len() == 1 && targets[0]["id"].as_str() == Some(id.as_str())
            })
            && (expected_operation != "preview-active" || targets.len() == 1);
    }
    let Some(request_body) = request.body.as_ref() else {
        return false;
    };
    if operation == OwnedCardOperation::PurgeRecycle {
        let Some(ids) = body["ids"].as_array() else {
            return false;
        };
        let Some(targets) = request_body["targets"].as_array() else {
            return false;
        };
        return body["operation"] == "purge-recycle"
            && (1..=OWNED_DELETE_TARGET_LIMIT).contains(&ids.len())
            && ids.iter().all(valid_deletion_id)
            && ids.len() == targets.len()
            && ids
                .iter()
                .filter_map(serde_json::Value::as_str)
                .collect::<std::collections::BTreeSet<_>>()
                == targets
                    .iter()
                    .filter_map(|target| target["id"].as_str())
                    .collect::<std::collections::BTreeSet<_>>()
            && ids
                .iter()
                .filter_map(serde_json::Value::as_str)
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                == ids.len();
    }
    body["operation"]
        == if operation == OwnedCardOperation::SoftDelete {
            "soft-delete"
        } else {
            "purge-active"
        }
        && valid_deletion_id(&body["id"])
        && body["id"] == request_body["id"]
}

/// 数字只接受 canonical 十进制，不接受指数、正号、空白或前导零。
fn canonical_recycle_number(value: &str, min: u64, max: u64) -> bool {
    value
        .parse::<u64>()
        .is_ok_and(|number| number >= min && number <= max && number.to_string() == value)
}

fn prepare_recycle_request(
    request: &mut CloudRouteRequest,
    operation: OwnedCardOperation,
    owner: u64,
) -> Result<(), CloudError> {
    if request.body.is_some() {
        return Err(invalid_request("回收站读取不允许携带请求体"));
    }
    let query = request.query.get_or_insert_with(Default::default);
    let detail = operation == OwnedCardOperation::RecycleDetail;
    if query.keys().any(|key| {
        key != "expectedUserId"
            && if detail {
                key != "id"
            } else {
                !matches!(key.as_str(), "limit" | "offset" | "type")
            }
    }) || query
        .get("expectedUserId")
        .is_some_and(|value| value != &owner.to_string())
    {
        return Err(invalid_request("回收站查询包含不允许的字段或账号"));
    }
    if detail {
        let id = query
            .get("id")
            .ok_or_else(|| invalid_request("缺少回收站数据卡 ID"))?;
        if !valid_card_id(&serde_json::Value::String(id.clone())) {
            return Err(invalid_request("回收站数据卡 ID 无效"));
        }
        query.insert("id".into(), trim_card_id(id).to_owned());
    } else {
        let limit = query.entry("limit".into()).or_insert_with(|| "12".into());
        if !canonical_recycle_number(limit, 1, 24) {
            return Err(invalid_request("回收站分页大小无效"));
        }
        let offset = query.entry("offset".into()).or_insert_with(|| "0".into());
        if !canonical_recycle_number(offset, 0, MAX_SAFE_USER_ID - 24)
            || query
                .get("type")
                .is_some_and(|kind| !valid_card_type(&serde_json::Value::String(kind.clone())))
        {
            return Err(invalid_request("回收站分页偏移或类型无效"));
        }
    }
    query.insert("expectedUserId".into(), owner.to_string());
    Ok(())
}

fn nonnegative_safe_integer(value: &serde_json::Value) -> bool {
    value.as_f64().is_some_and(|number| {
        number >= 0.0 && number <= MAX_SAFE_USER_ID as f64 && number.fract() == 0.0
    })
}

fn valid_recycle_card(card: &serde_json::Value, detail: bool) -> bool {
    let Some(object) = card.as_object() else {
        return false;
    };
    object.keys().all(|key| {
        matches!(
            key.as_str(),
            "id" | "type"
                | "name"
                | "description"
                | "is_public"
                | "review_status"
                | "created_at"
                | "updated_at"
                | "deleted_at"
                | "usage_count"
                | "like_count"
                | "isLegacyQuestionnaire"
        ) || (detail && key == "data")
    }) && valid_card_id(&card["id"])
        && valid_card_type(&card["type"])
        && card["isLegacyQuestionnaire"]
            .as_bool()
            .is_some_and(|legacy| !legacy || card["type"] == "character")
        && card["name"].is_string()
        && ["description", "created_at", "updated_at"]
            .iter()
            .all(|key| {
                card.get(*key)
                    .is_some_and(|value| value.is_null() || value.is_string())
            })
        && card["is_public"]
            .as_f64()
            .is_some_and(|value| [-1.0, 0.0, 1.0].contains(&value))
        && card.get("review_status").is_some_and(|value| {
            value.is_null() || matches!(value.as_str(), Some("pending" | "approved" | "rejected"))
        })
        && card["deleted_at"]
            .as_str()
            .is_some_and(|value| !value.is_empty())
        && nonnegative_safe_integer(&card["usage_count"])
        && nonnegative_safe_integer(&card["like_count"])
        && (!detail
            || card["data"]
                .as_str()
                .is_some_and(|data| data.len() <= RECYCLE_CARD_DATA_MAX_BYTES))
}

fn valid_recycle_response(
    request: &CloudRouteRequest,
    operation: OwnedCardOperation,
    body: &serde_json::Value,
) -> bool {
    let Some(envelope) = body.as_object() else {
        return false;
    };
    let Some(query) = request.query.as_ref() else {
        return false;
    };
    let detail = operation == OwnedCardOperation::RecycleDetail;
    if envelope.keys().any(|key| {
        !matches!(
            key.as_str(),
            "success" | "accountFenceVersion" | "ownerUserId"
        ) && if detail {
            key != "card"
        } else {
            !matches!(
                key.as_str(),
                "cards" | "total" | "filteredCount" | "nextOffset"
            )
        }
    }) {
        return false;
    }
    if detail {
        return valid_recycle_card(&body["card"], true)
            && body["card"]["id"].as_str().map(trim_card_id)
                == query.get("id").map(String::as_str);
    }
    let limit = query
        .get("limit")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(12);
    let Some(cards) = body["cards"].as_array() else {
        return false;
    };
    let offset = query
        .get("offset")
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);
    cards.len() <= limit
        && cards.iter().all(|card| {
            valid_recycle_card(card, false)
                && query.get("type").is_none_or(|kind| {
                    card["type"].as_str() == Some(kind.as_str())
                        || (kind == "questionnaire"
                            && card["type"] == "character"
                            && card["isLegacyQuestionnaire"] == true)
                })
        })
        && nonnegative_safe_integer(&body["total"])
        && nonnegative_safe_integer(&body["filteredCount"])
        && body["filteredCount"].as_f64().is_some_and(|count| {
            count >= cards.len() as f64
                && body["total"].as_f64().is_some_and(|total| count <= total)
        })
        && body.get("nextOffset").is_some_and(|value| {
            value.is_null()
                || (nonnegative_safe_integer(value)
                    && value.as_f64().is_some_and(|next| {
                        next == (offset + cards.len() as u64) as f64
                            && next > offset as f64
                            && body["filteredCount"]
                                .as_f64()
                                .is_some_and(|count| next < count)
                    }))
        })
}

/// 只把符合已冻结安全协议的成功响应交给 renderer。非 2xx 保留原状态，
/// 让业务层区分明确拒绝/不确定；缺字段、旧 ack、异常 2xx 不能伪装成功。
fn validate_owned_card_response(
    request: &CloudRouteRequest,
    operation: OwnedCardOperation,
    status: u16,
    body: &serde_json::Value,
) -> Result<(), CloudError> {
    if !(200..300).contains(&status) {
        return Ok(());
    }
    let expected_status = if operation == OwnedCardOperation::Create {
        201
    } else {
        200
    };
    let expected_owner = request
        .expected_user_id
        .filter(|id| *id > 0 && *id <= MAX_SAFE_USER_ID);
    let envelope_valid = status == expected_status
        && body["success"] == true
        && body["accountFenceVersion"].as_f64() == Some(1.0)
        && expected_owner.is_some()
        && body["ownerUserId"].as_f64() == expected_owner.map(|owner| owner as f64);
    let payload_valid = match operation {
        OwnedCardOperation::Restore => {
            body.as_object().is_some_and(|envelope| {
                envelope.len() == 7
                    && envelope.keys().all(|key| {
                        matches!(
                            key.as_str(),
                            "success"
                                | "accountFenceVersion"
                                | "restoreProtocolVersion"
                                | "ownerUserId"
                                | "operation"
                                | "id"
                                | "version"
                        )
                    })
            }) && body["restoreProtocolVersion"].as_f64() == Some(1.0)
                && body["operation"] == "restore"
                && valid_deletion_id(&body["id"])
                && valid_replacement_version(&body["version"])
                && request.body.as_ref().is_some_and(|request_body| {
                    body["id"] == request_body["id"] && body["version"] == request_body["version"]
                })
        }
        OwnedCardOperation::DeletePreview
        | OwnedCardOperation::SoftDelete
        | OwnedCardOperation::PurgeActive
        | OwnedCardOperation::PurgeRecycle => valid_deletion_response(request, operation, body),
        OwnedCardOperation::RecyclePage | OwnedCardOperation::RecycleDetail => {
            valid_recycle_response(request, operation, body)
        }
        OwnedCardOperation::Create => valid_card_id(&body["id"]),
        OwnedCardOperation::Replace => {
            valid_card_id(&body["id"])
                && body["id"].as_str().map(trim_card_id)
                    == request
                        .body
                        .as_ref()
                        .and_then(|request| request["id"].as_str())
                        .map(trim_card_id)
                && body["replacementVersion"].as_f64() == Some(1.0)
                && body["pendingReview"].is_boolean()
        }
        OwnedCardOperation::Metadata => {
            body.as_object().is_some_and(|body| {
                body.keys().all(|key| {
                    matches!(
                        key.as_str(),
                        "success"
                            | "id"
                            | "accountFenceVersion"
                            | "ownerUserId"
                            | "metadataVersion"
                    )
                })
            }) && valid_card_id(&body["id"])
                && body["id"].as_str().map(trim_card_id)
                    == request
                        .body
                        .as_ref()
                        .and_then(|request| request["id"].as_str())
                        .map(trim_card_id)
                && body["metadataVersion"].as_f64() == Some(1.0)
        }
        OwnedCardOperation::ReplacementTarget => {
            let target = &body["target"];
            valid_card_id(&target["id"])
                && target["id"].as_str().map(trim_card_id)
                    == request
                        .query
                        .as_ref()
                        .and_then(|query| query.get("id"))
                        .map(|id| trim_card_id(id))
                && valid_card_type(&target["type"])
                && target["name"].is_string()
                && target
                    .get("description")
                    .is_some_and(|value| value.is_null() || value.is_string())
                && target["isPublic"]
                    .as_f64()
                    .is_some_and(|value| [-1.0, 0.0, 1.0].contains(&value))
                && target.get("reviewStatus").is_some_and(|value| {
                    value.is_null()
                        || matches!(value.as_str(), Some("pending" | "approved" | "rejected"))
                })
                && target["hasPendingUpdate"].is_boolean()
                && valid_replacement_version(&target["version"])
        }
    };
    if !envelope_valid || !payload_valid {
        return Err(CloudError::invalid_response("云端所属卡操作"));
    }
    Ok(())
}

/// `dispatch_cloud_route` 的宿主环境：CloudState 单例、secret store、
/// 该命令面的固定路由表与可选公开缓存句柄——随命令入口而不同，不随
/// 单笔请求变化。
struct CloudDispatchEnv<'a> {
    state: &'a CloudState,
    secrets: &'a dyn SecretStore,
    routes: &'static [CloudRoute],
    public_cache: Option<&'a crate::public_cache::PublicReadCache>,
}

/// 固定路由窄请求的公共分发：
///
/// - `query`/`body` 只是业务参数——renderer 携带 URL/path/header/凭据字段的
///   尝试在 `deny_unknown_fields` 处被拒；
/// - Required 路由在本地无会话时直接 `not-authenticated`，不产生网络请求；
///   服务端对 Required 路由回 401 时，fenced/创建请求只报告；其余旧调用
///   保持清本地凭据语义，响应仍原样回给 renderer；
/// - 任何传输失败都是 `network-error`/`server-unavailable`，绝不伪装成
///   业务成功。
async fn dispatch_cloud_route(
    env: &CloudDispatchEnv<'_>,
    mut request: CloudRouteRequest,
    context: &str,
    response_max_bytes: usize,
    body_max_bytes: usize,
) -> Result<CloudRouteResponse, CloudError> {
    let route = lookup_cloud_route(env.routes, &request.route_id)
        .ok_or_else(|| invalid_request("未知的云端路由标识"))?;

    if route.id == "random-public-card.query"
        && (request.body.is_some()
            || request.expected_user_id.is_some()
            || request.query.as_ref().is_none_or(|query| {
                query.len() != 1 || query.get("type").map(String::as_str) != Some("character")
            }))
    {
        return Err(invalid_request("随机公开角色只允许固定 character 查询"));
    }

    let owned_operation = owned_card_operation(route.id);
    if owned_operation.is_some() && request.expected_user_id.is_none() {
        return Err(invalid_request("云端所属卡操作必须提供 expectedUserId"));
    }

    if request.body.is_some() && route.method == reqwest::Method::GET {
        return Err(invalid_request("GET 路由不允许携带请求体"));
    }
    if let Some(query) = &request.query {
        if query.len() > CLOUD_ROUTE_QUERY_MAX_PAIRS {
            return Err(invalid_request("查询参数过多"));
        }
        for (key, value) in query {
            if key.is_empty()
                || key.len() > CLOUD_ROUTE_QUERY_KEY_MAX
                || value.len() > CLOUD_ROUTE_QUERY_VALUE_MAX
            {
                return Err(invalid_request("查询参数超出大小约束"));
            }
        }
    }

    if request
        .expected_user_id
        .is_some_and(|id| id == 0 || id > MAX_SAFE_USER_ID)
    {
        return Err(invalid_request("账号标识超出允许范围"));
    }
    // 需要会话的请求只使用冻结快照；公开卡读取独立于账号及凭据存储状态。
    let snapshot = match route.auth {
        CloudRouteAuth::Anonymous if request.expected_user_id.is_some() => {
            return Err(invalid_request("公开卡读取不接受账号标识"));
        }
        CloudRouteAuth::Anonymous => None,
        CloudRouteAuth::Required | CloudRouteAuth::Optional => {
            load_session_snapshot(env.state, env.secrets)?
        }
    };
    let session = snapshot.as_ref().map(|snapshot| &snapshot.session);
    if request
        .expected_user_id
        .is_some_and(|id| session.as_ref().map(|session| session.account.user_id) != Some(id))
    {
        return Err(CloudError::new(
            CloudErrorCode::NotAuthenticated,
            "当前账号已改变，请重新确认云端保存的所属账号",
        ));
    }
    if route.auth == CloudRouteAuth::Required && session.is_none() {
        return Err(CloudError::new(
            CloudErrorCode::NotAuthenticated,
            "该操作需要登录云端账号",
        ));
    }

    if let Some(operation) = owned_operation {
        let owner = session
            .as_ref()
            .ok_or_else(|| invalid_request("缺少冻结会话"))?
            .account
            .user_id;
        prepare_owned_card_request(&mut request, operation, owner)?;
    }

    let body_bytes = match &request.body {
        None => None,
        Some(body) => {
            let bytes =
                serde_json::to_vec(body).map_err(|_| invalid_request("请求体不是可序列化 JSON"))?;
            if bytes.is_empty() || bytes.len() > body_max_bytes {
                return Err(invalid_request("请求体超出大小约束"));
            }
            Some(bytes)
        }
    };

    let mut url = url::Url::parse(&format!("{}{}", env.state.origin, route.path))
        .map_err(|_| CloudError::new(CloudErrorCode::InternalError, "固定路由 URL 组装失败"))?;
    if let Some(query) = &request.query {
        url.query_pairs_mut().extend_pairs(query.iter());
    }

    // 所属卡写入及回收站读取不自动重放；连 reqwest 默认协议级 NACK 重试也禁用。
    let mutation_http = if matches!(
        owned_operation,
        Some(
            OwnedCardOperation::Create
                | OwnedCardOperation::Replace
                | OwnedCardOperation::Metadata
                | OwnedCardOperation::RecyclePage
                | OwnedCardOperation::RecycleDetail
                | OwnedCardOperation::DeletePreview
                | OwnedCardOperation::SoftDelete
                | OwnedCardOperation::PurgeActive
                | OwnedCardOperation::PurgeRecycle
                | OwnedCardOperation::Restore
        )
    ) {
        Some(
            cloud_client_builder()
                .retry(reqwest::retry::never())
                .build()
                .map_err(|_| {
                    CloudError::new(CloudErrorCode::InternalError, "云端保存客户端初始化失败")
                })?,
        )
    } else {
        None
    };
    let http = mutation_http.as_ref().unwrap_or(&env.state.http);
    let mut builder = http
        .request(route.method.clone(), url)
        .header(reqwest::header::ORIGIN, &env.state.origin)
        .header(reqwest::header::ACCEPT, "application/json");
    if let Some(session) = &session {
        builder = builder.header(reqwest::header::COOKIE, &session.cookie);
    }
    if let Some(bytes) = body_bytes {
        builder = builder
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(bytes);
    }

    // D5.1-K1：只有固定公开路由进入持久缓存观察；发送前取并发快照
    // （epoch + mutation_seq），防止在途响应复活撤回/清理后的状态。
    // 观察失败（缓存未开/损坏）不阻塞在线请求——本次响应只带
    // `cache.outcome = 'unavailable'`。缓存读写是同步 SQLite I/O，
    // 两次接触都放进受控阻塞任务，不占用 async worker、也不拖延已经
    // 拿到的线上结果。
    let observes_public = env.public_cache.is_some() && route.id == PUBLIC_READ_CARDS_ROUTE_ID;
    let observe_handle = if observes_public {
        env.public_cache.cloned()
    } else {
        None
    };
    let observe_ticket = match observe_handle.clone() {
        Some(cache) => tokio::task::spawn_blocking(move || cache.begin_observe())
            .await
            .ok()
            .flatten(),
        None => None,
    };

    let response = builder
        .timeout(SHORT_REQUEST_TIMEOUT)
        .send()
        .await
        .map_err(|error| CloudError::network(context, &error))?;

    let status = response.status().as_u16();
    // Fenced 请求及所有创建请求的迟到 401 只报告，不能删掉切换后的会话。
    // 旧读取/消息请求仍清理失效凭据，但只清理原 raw + generation。
    if route.auth == CloudRouteAuth::Required
        && status == 401
        && request.expected_user_id.is_none()
        && route.id != "data-cards.create"
    {
        if let Some(snapshot) = &snapshot {
            clear_session_if_current(
                env.secrets,
                &snapshot.raw,
                Some((env.state, snapshot.epoch)),
            )?;
        }
    }

    // `Cache-Control` 是缓存的存储许可证据，必须在 body 流被消费前取出。
    // RFC 9111 允许同名字段多次出现——`public` 与 `no-store` 分处两个字段
    // 值时必须合并判定；任一值不可解析按「无许可」收口。
    let cache_control = if observes_public {
        merged_cache_control(response.headers())
    } else {
        None
    };

    let body = match read_bounded_json(response, context, response_max_bytes).await {
        Ok(body) => body,
        // 安全端点尚未部署时常由网关返回 HTML 404/405；保留确定的 HTTP 状态，
        // 不能把它伪装成成功或降级旧路径。未知 409/5xx 仍由 caller 保留不确定态。
        Err(error)
            if owned_operation.is_some()
                && !(200..300).contains(&status)
                && error.code == CloudErrorCode::InvalidResponse =>
        {
            serde_json::Value::Null
        }
        Err(error) => return Err(error),
    };
    if let Some(operation) = owned_operation {
        validate_owned_card_response(&request, operation, status, &body)?;
        if (200..300).contains(&status)
            && (is_deletion_operation(operation)
                || matches!(
                    operation,
                    OwnedCardOperation::RecyclePage
                        | OwnedCardOperation::RecycleDetail
                        | OwnedCardOperation::Restore
                ))
        {
            let _guard = account_session_gate()?;
            let current = env
                .secrets
                .resolve(ACCOUNT_SESSION_REF)
                .map_err(|error| CloudError::from_secret_store(&error))?;
            if snapshot.as_ref().is_none_or(|snapshot| {
                env.state.account_epoch.load(Ordering::SeqCst) != snapshot.epoch
                    || !same_session_identity(current.as_deref(), &snapshot.session)
            }) {
                return Err(CloudError::new(
                    CloudErrorCode::NotAuthenticated,
                    "账号会话已改变，请重新读取并确认所属卡操作",
                ));
            }
        }
    }
    if route.id == "random-public-card.query" && (200..300).contains(&status) {
        let card = &body["card"];
        let bounded_text = |value: &serde_json::Value| {
            value.as_str().is_some_and(|text| {
                !text.trim().is_empty() && text.trim().encode_utf16().count() <= 256
            })
        };
        if body["success"] != true
            || !bounded_text(&card["id"])
            || card["type"] != "character"
            || !(card["is_public"] == 1 || card["is_public"] == true)
            || card["review_status"] != "approved"
            || !card["deleted_at"].is_null()
            || !bounded_text(&card["updated_at"])
        {
            return Err(CloudError::invalid_response("随机公开角色"));
        }
    }
    let cache = if observes_public {
        Some(match (observe_ticket, observe_handle) {
            (Some(ticket), Some(cache)) => {
                let scope = env.state.origin.clone();
                let query = request.query.clone();
                let body_for_cache = body.clone();
                tokio::task::spawn_blocking(move || {
                    cache.observe_response(
                        &ticket,
                        &scope,
                        query.as_ref(),
                        cache_control.as_deref(),
                        status,
                        &body_for_cache,
                    )
                })
                .await
                .unwrap_or_else(|_| crate::public_cache::CacheOutcome::unavailable())
            }
            _ => crate::public_cache::CacheOutcome::unavailable(),
        })
    } else {
        None
    };
    Ok(CloudRouteResponse {
        status,
        body,
        cache,
    })
}

/// 合并重复的 `Cache-Control` 字段值为单份判定文本（RFC 9111 §5.2：
/// 同名字段可合并为一个逗号分隔列表）。缺头返回 `None`；任一值不是
/// 合法文本同样返回 `None`——「无法解析的存储许可」按无许可收口，
/// 不猜服务端意图。
fn merged_cache_control(headers: &reqwest::header::HeaderMap) -> Option<String> {
    let mut parts = Vec::new();
    for value in headers.get_all(reqwest::header::CACHE_CONTROL).iter() {
        parts.push(value.to_str().ok()?.to_owned());
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(", "))
    }
}

/// `public-data-cards.query`：K1 持久公开缓存唯一观察的路由。
const PUBLIC_READ_CARDS_ROUTE_ID: &str = "public-data-cards.query";

/// `cloud_card_library_request`：数据卡库的固定路由窄请求（D5.0e，
/// `DESK-ONLINE-010`）。边界语义见 `dispatch_cloud_route`。
///
/// `cache` 是 K1 公开持久缓存 state：只有 `public-data-cards.query` 的
/// 响应会进入观察（白名单投影 + epoch/revision 并发守卫），其余路由的
/// `response.cache` 恒为 `None`——私有路由从不靠近它。
pub async fn cloud_card_library_request(
    state: &CloudState,
    secrets: &dyn SecretStore,
    cache: &crate::public_cache::PublicReadCache,
    request: CloudRouteRequest,
) -> Result<CloudRouteResponse, CloudError> {
    let response_max_bytes = if request.route_id == "data-cards.recycle-detail.query" {
        RECYCLE_DETAIL_RESPONSE_MAX_BYTES
    } else {
        CARD_LIBRARY_RESPONSE_MAX_BYTES
    };
    dispatch_cloud_route(
        &CloudDispatchEnv {
            state,
            secrets,
            routes: CARD_LIBRARY_ROUTES,
            public_cache: Some(cache),
        },
        request,
        "数据卡请求",
        response_max_bytes,
        CARD_LIBRARY_BODY_MAX_BYTES,
    )
    .await
}

/// `cloud_messages_request`：消息中心的固定路由窄请求（D5.1d-1）。
/// 边界语义同 `dispatch_cloud_route`；`summary`/`read`/`read-all` 属
/// Required——无本地凭据不产生请求；`list` 匿名可读全站消息。
/// 消息路由一律不进入公开缓存（`None`）。
pub async fn cloud_messages_request(
    state: &CloudState,
    secrets: &dyn SecretStore,
    request: CloudRouteRequest,
) -> Result<CloudRouteResponse, CloudError> {
    dispatch_cloud_route(
        &CloudDispatchEnv {
            state,
            secrets,
            routes: MESSAGES_ROUTES,
            public_cache: None,
        },
        request,
        "消息请求",
        MESSAGES_RESPONSE_MAX_BYTES,
        MESSAGES_BODY_MAX_BYTES,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    pub use crate::hosted_preset::HostedPresetConfig as CloudHostedPresetConfig;
    use crate::secret::{SecretStore, SecretStoreError};
    use std::collections::BTreeMap;

    /* ── in-memory secret store ─────────────────────────────────────── */

    struct MemorySecrets {
        entries: Mutex<BTreeMap<String, String>>,
        deletions: std::sync::atomic::AtomicUsize,
        resolves: std::sync::atomic::AtomicUsize,
        fail_reads: std::sync::atomic::AtomicBool,
    }

    impl MemorySecrets {
        fn new() -> Self {
            Self {
                entries: Mutex::new(BTreeMap::new()),
                deletions: std::sync::atomic::AtomicUsize::new(0),
                resolves: std::sync::atomic::AtomicUsize::new(0),
                fail_reads: std::sync::atomic::AtomicBool::new(false),
            }
        }
    }

    impl SecretStore for MemorySecrets {
        fn set(&self, secret_ref: &str, value: &str) -> Result<(), SecretStoreError> {
            self.entries
                .lock()
                .unwrap()
                .insert(secret_ref.to_string(), value.to_string());
            Ok(())
        }
        fn exists(&self, secret_ref: &str) -> Result<bool, SecretStoreError> {
            Ok(self.entries.lock().unwrap().contains_key(secret_ref))
        }
        fn delete(&self, secret_ref: &str) -> Result<(), SecretStoreError> {
            self.deletions.fetch_add(1, Ordering::SeqCst);
            self.entries.lock().unwrap().remove(secret_ref);
            Ok(())
        }
        fn resolve(&self, secret_ref: &str) -> Result<Option<String>, SecretStoreError> {
            self.resolves.fetch_add(1, Ordering::SeqCst);
            if self.fail_reads.load(Ordering::SeqCst) {
                return Err(SecretStoreError::failure_for_test());
            }
            Ok(self.entries.lock().unwrap().get(secret_ref).cloned())
        }
    }

    /* ── 纯逻辑测试 ─────────────────────────────────────────────────── */

    #[test]
    fn callback_parse_accepts_valid_request() {
        let head = "GET /callback?code=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ&state=st-1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        let outcome = parse_callback_request(head, "st-1").expect("valid callback must parse");
        assert_eq!(outcome.code, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ");
    }

    #[test]
    fn callback_parse_rejects_state_mismatch() {
        let head = "GET /callback?code=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ&state=other HTTP/1.1\r\n\r\n";
        let error = parse_callback_request(head, "st-1").expect_err("state mismatch must fail");
        assert_eq!(error.code, CloudErrorCode::StateMismatch);
    }

    #[test]
    fn callback_parse_rejects_wrong_path_and_method() {
        let wrong_path =
            "GET /other?code=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ&state=st HTTP/1.1\r\n\r\n";
        assert_eq!(
            parse_callback_request(wrong_path, "st").unwrap_err().code,
            CloudErrorCode::InvalidResponse
        );
        let post = "POST /callback?code=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ&state=st HTTP/1.1\r\n\r\n";
        assert_eq!(
            parse_callback_request(post, "st").unwrap_err().code,
            CloudErrorCode::InvalidResponse
        );
    }

    #[test]
    fn callback_parse_rejects_bad_code_shape() {
        let head = "GET /callback?code=short&state=st HTTP/1.1\r\n\r\n";
        assert_eq!(
            parse_callback_request(head, "st").unwrap_err().code,
            CloudErrorCode::InvalidResponse
        );
    }

    #[test]
    fn pkce_challenge_is_s256_base64url() {
        let verifier = "v".repeat(50);
        let challenge = pkce_challenge(&verifier);
        assert_eq!(challenge.len(), 43);
        assert!(challenge
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }

    #[test]
    fn authorize_url_carries_required_params() {
        let url = build_authorize_url(
            "https://example.test",
            "st",
            "ch",
            "http://127.0.0.1:9/callback",
        );
        let parsed = url::Url::parse(&url).unwrap();
        assert_eq!(parsed.path(), AUTHORIZE_PATH);
        let pairs: HashMap<_, _> = parsed.query_pairs().into_owned().collect();
        assert_eq!(pairs.get("state").map(String::as_str), Some("st"));
        assert_eq!(pairs.get("code_challenge").map(String::as_str), Some("ch"));
        assert_eq!(
            pairs.get("code_challenge_method").map(String::as_str),
            Some("S256")
        );
        assert_eq!(
            pairs.get("redirect_uri").map(String::as_str),
            Some("http://127.0.0.1:9/callback")
        );
    }

    #[test]
    fn extracts_session_cookie_pair_only() {
        let mut headers = reqwest::header::HeaderMap::new();
        headers.append(
            reqwest::header::SET_COOKIE,
            "better-auth.session_data=abc; Path=/; HttpOnly"
                .parse()
                .unwrap(),
        );
        headers.append(
            reqwest::header::SET_COOKIE,
            "__Secure-better-auth.session_token=tok.signed; Path=/; HttpOnly"
                .parse()
                .unwrap(),
        );
        assert_eq!(
            extract_ba_session_cookie(&headers),
            Some("__Secure-better-auth.session_token=tok.signed".to_string())
        );
        assert_eq!(
            extract_ba_session_cookie(&reqwest::header::HeaderMap::new()),
            None
        );
    }

    #[test]
    fn hosted_contract_compatibility_matches_ts_rule() {
        assert!(is_hosted_contract_compatible("g25e1-v1", "g25e1-v1"));
        assert!(is_hosted_contract_compatible("g25e1-v2", "g25e1-v1"));
        assert!(is_hosted_contract_compatible("g25e1-v1", "g25e1-v2"));
        assert!(!is_hosted_contract_compatible("g25e1-v3", "g25e1-v1"));
        assert!(!is_hosted_contract_compatible("g26e1-v1", "g25e1-v1"));
        assert!(!is_hosted_contract_compatible("garbage", "g25e1-v1"));
        assert!(!is_hosted_contract_compatible("g25e1-v1", "garbage"));
    }

    #[test]
    fn session_record_roundtrip_and_corrupt_cleanup() {
        let secrets = MemorySecrets::new();
        let record = StoredSession {
            cookie: "better-auth.session_token=tok".to_string(),
            activity_token: Some("synthetic-activity-token".to_string()),
            auth_key: None,
            session_expires_at: Some("2026-10-12T00:00:00Z".to_string()),
            account: CloudAccountRecord {
                user_id: 7,
                username: "homura".to_string(),
                display_name: None,
            },
        };
        store_session(&secrets, &record).expect("store must succeed");
        let loaded = load_session(&secrets)
            .expect("load must succeed")
            .expect("record must exist");
        assert_eq!(loaded.account.username, "homura");
        assert_eq!(loaded.cookie, "better-auth.session_token=tok");

        // 损坏记录 → 视为未登录且清除，不让坏数据反复误导。
        secrets
            .set(ACCOUNT_SESSION_REF, "{broken json")
            .expect("write must succeed");
        assert!(load_session(&secrets).unwrap().is_none());
        assert!(!secrets.exists(ACCOUNT_SESSION_REF).unwrap());
    }

    /* ── mock HTTP 服务（手写最小 HTTP/1.1） ────────────────────────── */

    struct MockResponse {
        status: u16,
        headers: Vec<(String, String)>,
        body: String,
    }

    struct MockServer {
        origin: String,
        last_exchange_body: Mutex<Option<serde_json::Value>>,
        exchange_session_override: Mutex<Option<StoredSession>>,
        last_generate_body: Mutex<Option<serde_json::Value>>,
        last_generate_headers: Mutex<Option<String>>,
        get_session_ok: std::sync::atomic::AtomicBool,
        get_session_override: Mutex<Option<(u16, String)>>,
        get_session_request_seen: Mutex<Option<oneshot::Sender<()>>>,
        get_session_reply_gate: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
        sign_out_requests: Mutex<Vec<(String, serde_json::Value)>>,
        sign_out_status: Mutex<u16>,
        sign_out_request_seen: Mutex<Option<oneshot::Sender<()>>>,
        sign_out_reply_gate: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
        hosted_sse_body: Mutex<Option<String>>,
        /// `Some((status, body))` 时 readiness 路由返回覆盖响应（测门禁分支）。
        readiness_override: Mutex<Option<(u16, String)>>,
        last_readiness_head: Mutex<Option<String>>,
        readiness_extra_headers: Mutex<Vec<(String, String)>>,
        readiness_count: std::sync::atomic::AtomicUsize,
        readiness_reply_gate: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
        readiness_seen: Mutex<Option<oneshot::Sender<()>>>,
        hosted_json_extra_headers: Mutex<Vec<(String, String)>>,
        /// `Some((status, body))` 时非流式生成路由返回覆盖响应（测错误页/透传分支）。
        hosted_json_response: Mutex<Option<(u16, String)>>,
        /// 最近一次命中数据卡路由表路径的请求（target、原始 head、JSON body）。
        last_card_request: Mutex<Option<(String, String, Option<serde_json::Value>)>>,
        /// `Some((status, body))` 时卡库路由返回覆盖响应（测 401/错误分支）。
        card_response_override: Mutex<Option<(u16, String)>>,
        card_request_count: std::sync::atomic::AtomicUsize,
        card_reply_gate: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
        card_request_seen: Mutex<Option<oneshot::Sender<()>>>,
        /// 卡库路由响应附加头（K1：注入 `Cache-Control` 存储许可证据）。
        card_extra_headers: Mutex<Vec<(String, String)>>,
        /// 最近一次 `/api/me/profile` 请求的原始 head（断言 cookie 注入）。
        last_me_profile_head: Mutex<Option<String>>,
        last_me_profile_body: Mutex<Option<serde_json::Value>>,
        me_profile_count: std::sync::atomic::AtomicUsize,
        me_profile_reply_gate: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
        /// `Some((status, body))` 时资料路由返回覆盖响应（测 401/越界分支）。
        me_profile_override: Mutex<Option<(u16, String)>>,
        shutdown: CancellationToken,
    }

    fn spawn_mock_server() -> Arc<MockServer> {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind mock");
        listener.set_nonblocking(true).expect("nonblocking");
        let port = listener.local_addr().unwrap().port();
        let server = Arc::new(MockServer {
            origin: format!("http://127.0.0.1:{port}"),
            last_exchange_body: Mutex::new(None),
            exchange_session_override: Mutex::new(None),
            last_generate_body: Mutex::new(None),
            last_generate_headers: Mutex::new(None),
            get_session_ok: std::sync::atomic::AtomicBool::new(true),
            get_session_override: Mutex::new(None),
            get_session_request_seen: Mutex::new(None),
            get_session_reply_gate: Mutex::new(None),
            sign_out_requests: Mutex::new(Vec::new()),
            sign_out_status: Mutex::new(200),
            sign_out_request_seen: Mutex::new(None),
            sign_out_reply_gate: Mutex::new(None),
            hosted_sse_body: Mutex::new(None),
            readiness_override: Mutex::new(None),
            last_readiness_head: Mutex::new(None),
            readiness_extra_headers: Mutex::new(Vec::new()),
            readiness_count: std::sync::atomic::AtomicUsize::new(0),
            readiness_reply_gate: Mutex::new(None),
            readiness_seen: Mutex::new(None),
            hosted_json_extra_headers: Mutex::new(Vec::new()),
            hosted_json_response: Mutex::new(None),
            last_card_request: Mutex::new(None),
            card_response_override: Mutex::new(None),
            card_request_count: std::sync::atomic::AtomicUsize::new(0),
            card_reply_gate: Mutex::new(None),
            card_request_seen: Mutex::new(None),
            card_extra_headers: Mutex::new(Vec::new()),
            last_me_profile_head: Mutex::new(None),
            last_me_profile_body: Mutex::new(None),
            me_profile_count: std::sync::atomic::AtomicUsize::new(0),
            me_profile_reply_gate: Mutex::new(None),
            me_profile_override: Mutex::new(None),
            shutdown: CancellationToken::new(),
        });
        let handle = server.clone();
        std::thread::spawn(move || loop {
            if handle.shutdown.is_cancelled() {
                return;
            }
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let server = handle.clone();
                    std::thread::spawn(move || {
                        use std::io::{Read, Write};
                        // Windows 上 accept 的 socket 会继承 listener 的 nonblocking
                        // 标志：不设回阻塞模式，read 会在数据到达前直接 WouldBlock。
                        if stream.set_nonblocking(false).is_err() {
                            return;
                        }
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                        let mut buf = Vec::new();
                        let mut chunk = [0u8; 4096];
                        let deadline = std::time::Instant::now() + Duration::from_secs(5);
                        let head_end = loop {
                            if std::time::Instant::now() > deadline {
                                return;
                            }
                            match stream.read(&mut chunk) {
                                Ok(0) => return,
                                Ok(n) => {
                                    buf.extend_from_slice(&chunk[..n]);
                                    if let Some(end) = find_subslice(&buf, b"\r\n\r\n") {
                                        break end;
                                    }
                                }
                                Err(_) => return,
                            }
                        };
                        let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
                        let line = head.lines().next().unwrap_or_default().to_string();
                        let mut parts = line.split_whitespace();
                        let _method = parts.next().unwrap_or_default();
                        let target = parts.next().unwrap_or_default().to_string();

                        let content_length = head
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .and_then(|v| v.trim().parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        while buf.len() < head_end + 4 + content_length {
                            match stream.read(&mut chunk) {
                                Ok(0) => break,
                                Ok(n) => buf.extend_from_slice(&chunk[..n]),
                                Err(_) => return,
                            }
                        }
                        let body_bytes = &buf[head_end + 4..];

                        let response = server.route(&target, &head, body_bytes);
                        let mut reply = format!(
                            "HTTP/1.1 {}\r\nContent-Length: {}\r\nConnection: close\r\n",
                            response.status,
                            response.body.len()
                        );
                        for (name, value) in &response.headers {
                            reply.push_str(&format!("{name}: {value}\r\n"));
                        }
                        reply.push_str("\r\n");
                        reply.push_str(&response.body);
                        let _ = stream.write_all(reply.as_bytes());
                    });
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(_) => return,
            }
        });
        server
    }

    impl MockServer {
        fn route(&self, target: &str, head: &str, body: &[u8]) -> MockResponse {
            let json = |payload: serde_json::Value| MockResponse {
                status: 200,
                headers: vec![("Content-Type".to_string(), "application/json".to_string())],
                body: payload.to_string(),
            };
            match target.split('?').next().unwrap_or(target) {
                EXCHANGE_PATH => {
                    let parsed: serde_json::Value =
                        serde_json::from_slice(body).unwrap_or(serde_json::json!({}));
                    *self.last_exchange_body.lock().unwrap() = Some(parsed.clone());
                    if parsed["codeVerifier"].is_null() || parsed["code"].is_null() {
                        return MockResponse {
                            status: 401,
                            headers: vec![],
                            body: r#"{"error":"invalid grant","code":"invalid-grant"}"#.to_string(),
                        };
                    }
                    let session = self
                        .exchange_session_override
                        .lock()
                        .unwrap()
                        .clone()
                        .unwrap_or(StoredSession {
                            cookie: "better-auth.session_token=native.tok".into(),
                            activity_token: Some("synthetic-activity-token".into()),
                            auth_key: None,
                            session_expires_at: Some("2026-10-12T00:00:00.000Z".into()),
                            account: CloudAccountRecord {
                                user_id: 7,
                                username: "homura".into(),
                                display_name: Some("homura".into()),
                            },
                        });
                    MockResponse {
                        status: 200,
                        headers: vec![
                            ("Content-Type".to_string(), "application/json".to_string()),
                            (
                                "Set-Cookie".to_string(),
                                format!("{}; Path=/; HttpOnly", session.cookie),
                            ),
                        ],
                        body: serde_json::json!({
                            "protocolVersion": "desktop-auth-v1",
                            "account": session.account,
                            "sessionExpiresAt": session.session_expires_at
                        })
                        .to_string(),
                    }
                }
                GET_SESSION_PATH => {
                    if let Some(seen) = self.get_session_request_seen.lock().unwrap().take() {
                        let _ = seen.send(());
                    }
                    if let Some(wait) = self.get_session_reply_gate.lock().unwrap().take() {
                        wait.recv_timeout(Duration::from_secs(3))
                            .expect("release session response");
                    }
                    if let Some((status, body)) = self.get_session_override.lock().unwrap().clone()
                    {
                        return MockResponse {
                            status,
                            headers: vec![("Content-Type".into(), "application/json".into())],
                            body,
                        };
                    }
                    if self
                        .get_session_ok
                        .load(std::sync::atomic::Ordering::SeqCst)
                    {
                        json(serde_json::json!({
                            "session": {"id": "s1", "userId": "au_1", "expiresAt": "2026-10-12T00:00:00Z"},
                            "user": {"id": "au_1"}
                        }))
                    } else {
                        // Better Auth returns a top-level null for an absent/expired session.
                        json(serde_json::Value::Null)
                    }
                }
                SIGN_OUT_PATH => {
                    self.sign_out_requests
                        .lock()
                        .unwrap()
                        .push((head.to_string(), serde_json::from_slice(body).unwrap()));
                    if let Some(seen) = self.sign_out_request_seen.lock().unwrap().take() {
                        let _ = seen.send(());
                    }
                    if let Some(wait) = self.sign_out_reply_gate.lock().unwrap().take() {
                        wait.recv_timeout(Duration::from_secs(3))
                            .expect("release sign-out response");
                    }
                    let mut response = json(serde_json::json!({"success": true}));
                    response.status = *self.sign_out_status.lock().unwrap();
                    response
                }
                ME_PROFILE_PATH | ME_PROFILE_AVATAR_PATH => {
                    self.me_profile_count
                        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    *self.last_me_profile_body.lock().unwrap() = serde_json::from_slice(body).ok();
                    *self.last_me_profile_head.lock().unwrap() = Some(head.to_string());
                    if let Some(gate) = self.me_profile_reply_gate.lock().unwrap().take() {
                        gate.recv_timeout(Duration::from_secs(5))
                            .expect("release profile response");
                    }
                    if let Some((status, override_body)) =
                        self.me_profile_override.lock().unwrap().clone()
                    {
                        return MockResponse {
                            status,
                            headers: vec![
                                ("Content-Type".to_string(), "application/json".to_string()),
                                ("Location".to_string(), ME_PROFILE_PATH.to_string()),
                            ],
                            body: override_body,
                        };
                    }
                    json(serde_json::json!({
                        "success": true,
                        "profile": {
                            "signature": "圆焰",
                            "avatarDataUrl": "data:image/webp;base64,QUJD"
                        }
                    }))
                }
                // 数据卡/消息路由表里的所有 path：记录请求后回 `{"success": true}`，
                // 覆盖响应优先（测 401 / 错误分支）。
                path if CARD_LIBRARY_ROUTES
                    .iter()
                    .chain(MESSAGES_ROUTES.iter())
                    .any(|route| route.path == path) =>
                {
                    *self.last_card_request.lock().unwrap() = Some((
                        target.to_string(),
                        head.to_string(),
                        serde_json::from_slice(body).ok(),
                    ));
                    self.card_request_count
                        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    if let Some(seen) = self.card_request_seen.lock().unwrap().take() {
                        let _ = seen.send(());
                    }
                    if let Some(wait) = self.card_reply_gate.lock().unwrap().take() {
                        wait.recv_timeout(Duration::from_secs(3))
                            .expect("release card reply");
                    }
                    let mut extra = self.card_extra_headers.lock().unwrap().clone();
                    if let Some((status, override_body)) =
                        self.card_response_override.lock().unwrap().clone()
                    {
                        let mut headers =
                            vec![("Content-Type".to_string(), "application/json".to_string())];
                        headers.append(&mut extra);
                        return MockResponse {
                            status,
                            headers,
                            body: override_body,
                        };
                    }
                    let mut response = if path == "/api/data-cards/create-owned" {
                        let mut response = json(
                            serde_json::json!({"success":true,"id":"new-card","ownerUserId":7,"accountFenceVersion":1}),
                        );
                        response.status = 201;
                        response
                    } else {
                        json(serde_json::json!({"success": true}))
                    };
                    response.headers.append(&mut extra);
                    response
                }
                DR_READINESS_PATH => {
                    *self.last_readiness_head.lock().unwrap() = Some(head.to_string());
                    self.readiness_count.fetch_add(1, Ordering::SeqCst);
                    if let Some(seen) = self.readiness_seen.lock().unwrap().take() {
                        let _ = seen.send(());
                    }
                    if let Some(gate) = self.readiness_reply_gate.lock().unwrap().take() {
                        gate.recv_timeout(Duration::from_secs(3))
                            .expect("release readiness");
                    }
                    let override_response = self.readiness_override.lock().unwrap().clone();
                    let mut response = match override_response {
                        Some((status, body)) => MockResponse {
                            status,
                            headers: vec![(
                                "Content-Type".to_string(),
                                "application/json".to_string(),
                            )],
                            body,
                        },
                        None => json(serde_json::json!({
                            "ok": true,
                            "contractVersion": "g25e1-v1"
                        })),
                    };
                    response
                        .headers
                        .extend(self.readiness_extra_headers.lock().unwrap().iter().cloned());
                    response
                }
                path if HOSTED_STREAM_ROUTES
                    .iter()
                    .any(|route| hosted_stream_path(route) == Some(path)) =>
                {
                    *self.last_generate_headers.lock().unwrap() = Some(head.to_string());
                    *self.last_generate_body.lock().unwrap() = serde_json::from_slice(body).ok();
                    let sse = self
                        .hosted_sse_body
                        .lock()
                        .unwrap()
                        .clone()
                        .unwrap_or_else(|| {
                            let mut sse = String::new();
                            for (name, data) in [
                                (
                                    "reasoning",
                                    r#"{"source":"sdk","status":"thinking","chunk":"让我想想"}"#,
                                ),
                                ("reasoning_done", r#"{"source":"sdk","status":"done"}"#),
                                ("markdown", r#"{"chunk":"一段正文"}"#),
                                ("telemetry", r#"{"version":1,"aiModel":"glm-5.3-flash"}"#),
                                ("done", r#"{"ok":true}"#),
                            ] {
                                sse.push_str(&format!("event: {name}\ndata: {data}\n\n"));
                            }
                            sse
                        });
                    MockResponse {
                        status: 200,
                        headers: vec![
                            (
                                "Content-Type".to_string(),
                                "text/event-stream; charset=utf-8".to_string(),
                            ),
                            ("Cache-Control".to_string(), "no-store".to_string()),
                        ],
                        body: sse,
                    }
                }
                path if HOSTED_JSON_ROUTES
                    .iter()
                    .any(|route| hosted_json_path(route) == Some(path)) =>
                {
                    *self.last_generate_headers.lock().unwrap() = Some(head.to_string());
                    *self.last_generate_body.lock().unwrap() = serde_json::from_slice(body).ok();
                    if let Some((status, override_body)) =
                        self.hosted_json_response.lock().unwrap().clone()
                    {
                        return MockResponse {
                            status,
                            headers: std::iter::once((
                                "Content-Type".to_string(),
                                "application/json".to_string(),
                            ))
                            .chain(self.hosted_json_extra_headers.lock().unwrap().clone())
                            .collect(),
                            body: override_body,
                        };
                    }
                    json(serde_json::json!({
                        "data": {"codename": "homura", "signature": "sig.v1"},
                        "aiMeta": {"aiModel": "glm-5.3-flash", "aiReasoning": {"status": "done", "source": "sdk"}}
                    }))
                }
                _ => MockResponse {
                    status: 404,
                    headers: vec![],
                    body: "{}".to_string(),
                },
            }
        }
    }

    fn rt() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("tokio runtime")
    }

    fn defer_sign_out_response(
        server: &MockServer,
    ) -> (oneshot::Receiver<()>, std::sync::mpsc::Sender<()>) {
        let (seen, ready) = oneshot::channel();
        *server.sign_out_request_seen.lock().unwrap() = Some(seen);
        let (release, wait) = std::sync::mpsc::channel();
        *server.sign_out_reply_gate.lock().unwrap() = Some(wait);
        (ready, release)
    }

    fn assert_only_original_sign_out(server: &MockServer, original: &StoredSession) {
        let requests = server.sign_out_requests.lock().unwrap();
        assert_eq!(requests.len(), 1, "only the original session is revoked");
        let (head, body) = &requests[0];
        assert_eq!(
            head.lines().next(),
            Some(format!("POST {SIGN_OUT_PATH} HTTP/1.1").as_str())
        );
        let cookies: Vec<_> = head
            .lines()
            .filter_map(|line| line.split_once(':'))
            .filter(|(name, _)| name.eq_ignore_ascii_case("cookie"))
            .map(|(_, value)| value.trim())
            .collect();
        assert_eq!(cookies, [original.cookie.as_str()]);
        assert_eq!(body, &serde_json::json!({}));
    }

    async fn assert_late_sign_out_keeps_login(replacement: &str, refresh_before_login: bool) {
        let server = spawn_mock_server();
        let state = CloudState::with_origin(&server.origin);
        let secrets = MemorySecrets::new();
        complete_session_cleanup_login(&state, &secrets).await;
        let original = load_session(&secrets).unwrap().unwrap();
        let original_raw = secrets.resolve(ACCOUNT_SESSION_REF).unwrap();
        let original_epoch = state.account_epoch.load(Ordering::SeqCst);
        *server.exchange_session_override.lock().unwrap() =
            Some(next_cleanup_session(&original, replacement));
        let (ready, release) = defer_sign_out_response(&server);
        let relogin = async {
            tokio::time::timeout(Duration::from_secs(3), ready)
                .await
                .expect("sign-out request must arrive")
                .unwrap();
            assert_only_original_sign_out(&server, &original);
            assert_eq!(
                state.account_epoch.load(Ordering::SeqCst),
                original_epoch + 1
            );

            if refresh_before_login {
                // 新 renderer 的 bootstrap/refresh 仍能调用既有 native 命令。
                // 服务端已作废 A，但退出响应尚未到达；不伪造 renderer 的登录成功。
                assert_eq!(
                    cloud_cached_account(&state, &secrets)
                        .unwrap()
                        .unwrap()
                        .account
                        .user_id,
                    original.account.user_id
                );
                *server.get_session_override.lock().unwrap() =
                    Some((200, r#"{"session":null,"user":null}"#.into()));
                assert!(matches!(
                    cloud_auth_status(&state, &secrets).await.unwrap(),
                    CloudSessionStatus::Expired
                ));
                assert!(matches!(
                    cloud_auth_status(&state, &secrets).await.unwrap(),
                    CloudSessionStatus::SignedOut
                ));
            }

            // 真实 begin/callback/exchange/await 最终调用 store_login_session，
            // 同字节重登也必须推进 native epoch；不直接写测试 secret map。
            complete_session_cleanup_login(&state, &secrets).await;
            let fresh = secrets.resolve(ACCOUNT_SESSION_REF).unwrap();
            assert!(fresh.is_some());
            if replacement == "same-bytes" {
                assert_eq!(fresh, original_raw, "exercise same-byte ABA");
            } else {
                assert_ne!(fresh, original_raw);
            }
            let fresh_epoch = state.account_epoch.load(Ordering::SeqCst);
            assert_eq!(fresh_epoch, original_epoch + 2);
            let deletions = secrets.deletions.load(Ordering::SeqCst);
            release.send(()).unwrap();
            (fresh, fresh_epoch, deletions)
        };
        let (result, (fresh, fresh_epoch, deletions)) =
            tokio::join!(cloud_sign_out(&state, &secrets), relogin);
        assert_only_original_sign_out(&server, &original);
        assert_eq!(state.account_epoch.load(Ordering::SeqCst), fresh_epoch);
        assert_eq!(
            secrets.resolve(ACCOUNT_SESSION_REF).unwrap(),
            fresh,
            "late sign-out must preserve the newer {replacement} login"
        );
        assert_eq!(
            secrets.deletions.load(Ordering::SeqCst),
            deletions,
            "late sign-out must not delete after the newer login"
        );
        assert_eq!(
            result
                .expect_err("stale sign-out must not report local sign-out success")
                .code,
            CloudErrorCode::StateMismatch
        );
        server.shutdown.cancel();
    }

    #[test]
    fn sign_out_late_reply_preserves_new_account_login() {
        rt().block_on(assert_late_sign_out_keeps_login("new-account", false));
    }

    #[test]
    fn sign_out_late_reply_preserves_same_byte_relogin() {
        rt().block_on(assert_late_sign_out_keeps_login("same-bytes", false));
    }

    #[test]
    fn sign_out_late_reply_preserves_login_after_refreshed_account_status() {
        // Native 链路证明刷新后的可登录前提；不冒称已运行 Tauri/renderer 重载。
        rt().block_on(assert_late_sign_out_keeps_login("new-account", true));
    }

    #[test]
    fn sign_out_current_session_deletes_after_success_or_server_failure() {
        rt().block_on(async {
            for status in [200, 503] {
                let server = spawn_mock_server();
                let state = CloudState::with_origin(&server.origin);
                let secrets = MemorySecrets::new();
                complete_session_cleanup_login(&state, &secrets).await;
                let original = load_session(&secrets).unwrap().unwrap();
                let original_raw = secrets.resolve(ACCOUNT_SESSION_REF).unwrap();
                *server.sign_out_status.lock().unwrap() = status;
                let (ready, release) = defer_sign_out_response(&server);
                let check_pending = async {
                    tokio::time::timeout(Duration::from_secs(3), ready)
                        .await
                        .expect("sign-out request must arrive")
                        .unwrap();
                    assert_eq!(secrets.resolve(ACCOUNT_SESSION_REF).unwrap(), original_raw);
                    assert_eq!(secrets.deletions.load(Ordering::SeqCst), 0);
                    release.send(()).unwrap();
                };
                let (result, ()) = tokio::join!(cloud_sign_out(&state, &secrets), check_pending);
                assert_eq!(result.unwrap().revoked, status == 200);
                assert_only_original_sign_out(&server, &original);
                assert!(cloud_cached_account(&state, &secrets).unwrap().is_none());
                assert_eq!(secrets.deletions.load(Ordering::SeqCst), 1);
                assert!(!cloud_sign_out(&state, &secrets).await.unwrap().revoked);
                assert_only_original_sign_out(&server, &original);
                server.shutdown.cancel();
            }
        });
    }

    #[test]
    fn sign_out_empty_and_corrupt_sessions_are_local_and_idempotent() {
        rt().block_on(async {
            for corrupt in [false, true] {
                let server = spawn_mock_server();
                let state = CloudState::with_origin(&server.origin);
                let secrets = MemorySecrets::new();
                if corrupt {
                    secrets.set(ACCOUNT_SESSION_REF, "{broken").unwrap();
                }
                assert!(!cloud_sign_out(&state, &secrets).await.unwrap().revoked);
                assert_eq!(state.account_epoch.load(Ordering::SeqCst), 1);
                assert!(!secrets.exists(ACCOUNT_SESSION_REF).unwrap());
                assert_eq!(
                    secrets.deletions.load(Ordering::SeqCst),
                    usize::from(corrupt)
                );
                assert!(!cloud_sign_out(&state, &secrets).await.unwrap().revoked);
                assert_eq!(state.account_epoch.load(Ordering::SeqCst), 2);
                assert!(server.sign_out_requests.lock().unwrap().is_empty());
                assert_eq!(
                    secrets.deletions.load(Ordering::SeqCst),
                    usize::from(corrupt)
                );
                server.shutdown.cancel();
            }
        });
    }

    #[test]
    fn sign_out_storage_failures_preserve_record_and_allow_retry() {
        struct FaultSecrets {
            inner: MemorySecrets,
            fail_read_at: std::sync::atomic::AtomicUsize,
            fail_delete: std::sync::atomic::AtomicBool,
        }
        impl SecretStore for FaultSecrets {
            fn set(&self, key: &str, value: &str) -> Result<(), SecretStoreError> {
                self.inner.set(key, value)
            }
            fn resolve(&self, key: &str) -> Result<Option<String>, SecretStoreError> {
                if self.fail_read_at.load(Ordering::SeqCst) > 0
                    && self.fail_read_at.fetch_sub(1, Ordering::SeqCst) == 1
                {
                    return Err(SecretStoreError::failure_for_test());
                }
                self.inner.resolve(key)
            }
            fn exists(&self, key: &str) -> Result<bool, SecretStoreError> {
                self.inner.exists(key)
            }
            fn delete(&self, key: &str) -> Result<(), SecretStoreError> {
                if self.fail_delete.swap(false, Ordering::SeqCst) {
                    return Err(SecretStoreError::failure_for_test());
                }
                self.inner.delete(key)
            }
        }

        rt().block_on(async {
            for corrupt in [false, true] {
                for failure in ["initial-read", "cleanup-read", "delete"] {
                    let server = spawn_mock_server();
                    let state = CloudState::with_origin(&server.origin);
                    let secrets = FaultSecrets {
                        inner: MemorySecrets::new(),
                        fail_read_at: std::sync::atomic::AtomicUsize::new(match failure {
                            "initial-read" => 1,
                            "cleanup-read" => 2,
                            _ => 0,
                        }),
                        fail_delete: std::sync::atomic::AtomicBool::new(failure == "delete"),
                    };
                    if corrupt {
                        secrets.set(ACCOUNT_SESSION_REF, "{broken").unwrap();
                    } else {
                        store_login_session(&state, &secrets, &stored_test_session()).unwrap();
                    }
                    let original = secrets.inner.resolve(ACCOUNT_SESSION_REF).unwrap();
                    let epoch = state.account_epoch.load(Ordering::SeqCst);
                    let error = cloud_sign_out(&state, &secrets).await.unwrap_err();
                    assert_eq!(error.code, CloudErrorCode::StorageUnavailable, "{failure}");
                    assert!(error.message.contains("操作系统凭据存储不可用"));
                    assert_eq!(
                        secrets.inner.resolve(ACCOUNT_SESSION_REF).unwrap(),
                        original
                    );
                    assert_eq!(secrets.inner.deletions.load(Ordering::SeqCst), 0);
                    assert_eq!(state.account_epoch.load(Ordering::SeqCst), epoch + 1);
                    assert_eq!(
                        server.sign_out_requests.lock().unwrap().len(),
                        usize::from(!corrupt && failure != "initial-read")
                    );

                    // 真正重试命令，证明失败没有毒化 gate，不能仅清掉测试标志后宣称恢复。
                    assert_eq!(
                        cloud_sign_out(&state, &secrets).await.unwrap().revoked,
                        !corrupt
                    );
                    assert!(!secrets.inner.exists(ACCOUNT_SESSION_REF).unwrap());
                    assert_eq!(secrets.inner.deletions.load(Ordering::SeqCst), 1);
                    server.shutdown.cancel();
                }
            }
        });
    }

    /// 完整链路：begin → 模拟浏览器回跳 → await → exchange → 凭据入库。
    /// 回放在测试侧验证 PKCE verifier 与 authorize_url 中的 challenge 构成
    /// S256 关系，证明两端协议一致。
    #[test]
    fn login_flow_end_to_end() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();

            let begin = cloud_login_begin(&state).await.expect("begin must succeed");
            let authorize = url::Url::parse(&begin.authorize_url).unwrap();
            let query: HashMap<_, _> = authorize.query_pairs().into_owned().collect();
            let redirect_uri = url::Url::parse(query["redirect_uri"].as_str()).unwrap();
            let callback_url = format!(
                "{}?code={}&state={}",
                redirect_uri,
                "c".repeat(43),
                query["state"].as_str()
            );
            let challenge = query["code_challenge"].to_string();

            // 并发：await 等回跳；模拟浏览器 GET loopback callback。
            let (outcome, callback_response) = tokio::join!(
                cloud_login_await(&state, &begin.flow_id, &secrets),
                reqwest::Client::new().get(&callback_url).send(),
            );
            assert!(callback_response
                .expect("callback request")
                .status()
                .is_success());
            let outcome = outcome.expect("await must succeed");

            let CloudLoginOutcome::SignedIn {
                account,
                session_expires_at,
            } = outcome
            else {
                panic!("login must succeed: {outcome:?}");
            };
            assert_eq!(account.username, "homura");
            assert_eq!(session_expires_at, "2026-10-12T00:00:00.000Z");

            // PKCE：服务端视角验证 verifier → challenge 是同一个 S256。
            let exchange = server.last_exchange_body.lock().unwrap().clone().unwrap();
            assert_eq!(exchange["code"].as_str(), Some("c".repeat(43).as_str()));
            assert_eq!(
                exchange["protocolVersion"].as_str(),
                Some("desktop-auth-v1")
            );
            let verifier = exchange["codeVerifier"].as_str().unwrap();
            assert_eq!(pkce_challenge(verifier), challenge);

            // 凭据已入库（cookie 对）且命名空间正确。
            let stored = load_session(&secrets).unwrap().expect("session stored");
            assert_eq!(stored.cookie, "better-auth.session_token=native.tok");
            assert_eq!(stored.account.user_id, 7);

            // 状态查询：active。
            match cloud_auth_status(&state, &secrets).await.unwrap() {
                CloudSessionStatus::Active { account, .. } => {
                    assert_eq!(account.username, "homura");
                }
                other => panic!("expected active status, got {other:?}"),
            }

            // 服务端否认会话 → expired + 本地凭据被清。
            server
                .get_session_ok
                .store(false, std::sync::atomic::Ordering::SeqCst);
            match cloud_auth_status(&state, &secrets).await.unwrap() {
                CloudSessionStatus::Expired => {}
                other => panic!("expected expired status, got {other:?}"),
            }
            assert!(!secrets.exists(ACCOUNT_SESSION_REF).unwrap());

            // 重新放入凭据 → sign_out：仅清理本次退出捕获且仍当前的本地凭据，revoked 反映服务端结果。
            store_session(&secrets, &stored).unwrap();
            let sign_out = cloud_sign_out(&state, &secrets).await.unwrap();
            assert!(sign_out.revoked);
            assert!(!secrets.exists(ACCOUNT_SESSION_REF).unwrap());

            // 在线探测：reachable + compatible。
            let online = cloud_online_status(&state, &secrets).await;
            assert!(online.reachable);
            assert_eq!(online.contract_version.as_deref(), Some("g25e1-v1"));
            assert_eq!(online.compatible, Some(true));
        });
    }

    #[test]
    fn login_cancel_and_state_mismatch_are_diagnosable() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();

            // 未知 flow → flow-not-found。
            let error = cloud_login_await(&state, "missing", &secrets)
                .await
                .expect_err("missing flow must fail");
            assert_eq!(error.code, CloudErrorCode::FlowNotFound);

            // 取消进行中 await → cancelled。await 持有 flow Arc，取消后由 listener
            // 的 cancel token 结束等待。
            let begin = cloud_login_begin(&state).await.unwrap();
            let (outcome, _) =
                tokio::join!(cloud_login_await(&state, &begin.flow_id, &secrets), async {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    assert!(cloud_login_cancel(&state, &begin.flow_id));
                });
            match outcome.unwrap() {
                CloudLoginOutcome::Cancelled => {}
                other => panic!("expected cancelled outcome, got {other:?}"),
            }

            // state 不匹配：回跳被拒，await 收到 failed。
            let begin = cloud_login_begin(&state).await.unwrap();
            let authorize = url::Url::parse(&begin.authorize_url).unwrap();
            let query: HashMap<_, _> = authorize.query_pairs().into_owned().collect();
            let redirect_uri = url::Url::parse(query["redirect_uri"].as_str()).unwrap();
            let bad_callback = format!("{}?code={}&state=forged", redirect_uri, "c".repeat(43));
            let (outcome, response) = tokio::join!(
                cloud_login_await(&state, &begin.flow_id, &secrets),
                reqwest::Client::new().get(&bad_callback).send(),
            );
            assert_eq!(response.unwrap().status().as_u16(), 400);
            match outcome.unwrap() {
                CloudLoginOutcome::Failed { code, .. } => {
                    assert_eq!(code, CloudErrorCode::StateMismatch);
                }
                other => panic!("expected state-mismatch failure, got {other:?}"),
            }
        });
    }

    #[test]
    fn unreachable_status_keeps_local_credentials() {
        rt().block_on(async {
            // 指向一个不可达的 origin（已关闭的端口）。
            let dead = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let port = dead.local_addr().unwrap().port();
            drop(dead);
            let state = CloudState::with_origin(&format!("http://127.0.0.1:{port}"));
            let secrets = MemorySecrets::new();
            store_session(
                &secrets,
                &StoredSession {
                    cookie: "better-auth.session_token=tok".to_string(),
                    activity_token: None,
                    auth_key: None,
                    session_expires_at: None,
                    account: CloudAccountRecord {
                        user_id: 1,
                        username: "u".to_string(),
                        display_name: None,
                    },
                },
            )
            .unwrap();

            match cloud_auth_status(&state, &secrets).await.unwrap() {
                CloudSessionStatus::Unreachable => {}
                other => panic!("expected unreachable, got {other:?}"),
            }
            // 不可达绝不等于已注销：凭据必须保留。
            assert!(secrets.exists(ACCOUNT_SESSION_REF).unwrap());

            let online = cloud_online_status(&state, &secrets).await;
            assert!(!online.reachable);
            assert_eq!(online.compatible, None);
        });
    }

    #[test]
    fn room_leases_revoke_on_same_byte_login_and_current_cleanup_only() {
        let state = CloudState::with_origin("http://127.0.0.1:9");
        let secrets = MemorySecrets::new();
        let original = stored_test_session();
        store_login_session(&state, &secrets, &original).unwrap();
        let first = room_account_lease(&state, &secrets, 7).unwrap();
        assert!(first.is_current(&state, &secrets).unwrap());
        store_login_session(&state, &secrets, &original).unwrap();
        let second = room_account_lease(&state, &secrets, 7).unwrap();
        assert!(first.cancel.is_cancelled());
        assert!(!first.is_current(&state, &secrets).unwrap());
        assert!(!first.clear_if_current(&state, &secrets).unwrap());
        assert!(!second.cancel.is_cancelled());
        assert!(second.clear_if_current(&state, &secrets).unwrap());
        assert!(second.cancel.is_cancelled());
        assert!(!second.is_current(&state, &secrets).unwrap());
        assert!(secrets.resolve(ACCOUNT_SESSION_REF).unwrap().is_none());
    }

    #[test]
    fn room_cleanup_io_stops_idle_socket_but_stale_aba_cleanup_does_not() {
        use futures_util::StreamExt;
        use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
        use tokio_tungstenite::tungstenite::Message;
        struct PresenceHandshake;
        impl tokio_tungstenite::tungstenite::handshake::server::Callback for PresenceHandshake {
            fn on_request(
                self,
                _: &Request,
                mut response: Response,
            ) -> Result<Response, tokio_tungstenite::tungstenite::handshake::server::ErrorResponse>
            {
                response.headers_mut().insert(
                    "sec-websocket-protocol",
                    crate::arena_room_protocol::PRESENCE_PROTOCOL
                        .parse()
                        .unwrap(),
                );
                Ok(response)
            }
        }
        struct DeleteFault {
            inner: MemorySecrets,
            fail: std::sync::atomic::AtomicBool,
        }
        impl SecretStore for DeleteFault {
            fn set(&self, key: &str, value: &str) -> Result<(), SecretStoreError> {
                self.inner.set(key, value)
            }
            fn resolve(&self, key: &str) -> Result<Option<String>, SecretStoreError> {
                self.inner.resolve(key)
            }
            fn exists(&self, key: &str) -> Result<bool, SecretStoreError> {
                self.inner.exists(key)
            }
            fn delete(&self, key: &str) -> Result<(), SecretStoreError> {
                if self.fail.load(Ordering::SeqCst) {
                    Err(SecretStoreError::failure_for_test())
                } else {
                    self.inner.delete(key)
                }
            }
        }
        rt().block_on(async {
            for fail_delete in [false, true] {
                let state = CloudState::with_origin("http://127.0.0.1:9");
                let secrets = DeleteFault {
                    inner: MemorySecrets::new(),
                    fail: std::sync::atomic::AtomicBool::new(fail_delete),
                };
                store_login_session(&state, &secrets, &stored_test_session()).unwrap();
                let old = room_account_lease(&state, &secrets, 7).unwrap();
                store_login_session(&state, &secrets, &stored_test_session()).unwrap();
                let current = room_account_lease(&state, &secrets, 7).unwrap();
                let (client_stream, server_stream) = tokio::io::duplex(4096);
                let (resync_tx, resync_rx) = tokio::sync::oneshot::channel();
                let server = tokio::spawn(async move {
                    let mut socket =
                        tokio_tungstenite::accept_hdr_async(server_stream, PresenceHandshake)
                            .await
                            .unwrap();
                    let mut resync_tx = Some(resync_tx);
                    while let Some(message) = socket.next().await {
                        match message.unwrap() {
                            Message::Text(text) => {
                                assert_eq!(
                                    serde_json::from_str::<serde_json::Value>(&text).unwrap()
                                        ["type"],
                                    "room.resync.request"
                                );
                                if let Some(tx) = resync_tx.take() {
                                    let _ = tx.send(());
                                }
                            }
                            Message::Close(_) => return true,
                            _ => {}
                        }
                    }
                    false
                });
                let mut socket = crate::arena_room_socket::RoomSocket::from_test_stream(
                    client_stream,
                    crate::arena_room_protocol::RoomTicket {
                        token: "synthetic-room-ticket".into(),
                        expires_in_seconds: 60,
                    },
                    tokio::time::Instant::now(),
                    current.cancel.child_token(),
                )
                .await
                .unwrap();
                assert!(!old.clear_if_current(&state, &secrets).unwrap());
                assert!(!current.cancel.is_cancelled());
                socket.request_resync().await.unwrap();
                tokio::time::timeout(Duration::from_secs(2), resync_rx)
                    .await
                    .unwrap()
                    .unwrap();
                let result = current.clear_if_current(&state, &secrets);
                if fail_delete {
                    assert_eq!(result.unwrap_err().code, CloudErrorCode::StorageUnavailable);
                    assert!(secrets
                        .inner
                        .resolve(ACCOUNT_SESSION_REF)
                        .unwrap()
                        .is_some());
                } else {
                    assert!(result.unwrap());
                }
                assert!(current.cancel.is_cancelled());
                // No next() is being polled: cancellation still closes the idle driver.
                assert!(tokio::time::timeout(Duration::from_secs(2), server)
                    .await
                    .unwrap()
                    .unwrap());
                socket.shutdown().await;
            }
        });
    }

    #[test]
    fn cached_corrupt_cleanup_cancels_room_lease_without_exposing_credentials() {
        let state = CloudState::with_origin("http://127.0.0.1:9");
        let secrets = MemorySecrets::new();
        store_login_session(&state, &secrets, &stored_test_session()).unwrap();
        let lease = room_account_lease(&state, &secrets, 7).unwrap();
        secrets.set(ACCOUNT_SESSION_REF, "{corrupt").unwrap();
        assert!(cloud_cached_account(&state, &secrets).unwrap().is_none());
        assert!(lease.cancel.is_cancelled());
        assert!(room_account_lease(&state, &secrets, 7).is_err());
    }

    #[test]
    fn cached_corrupt_cleanup_delete_failure_retires_room_without_claiming_deletion() {
        struct DeleteFailure(MemorySecrets);
        impl SecretStore for DeleteFailure {
            fn set(&self, key: &str, value: &str) -> Result<(), SecretStoreError> {
                self.0.set(key, value)
            }
            fn resolve(&self, key: &str) -> Result<Option<String>, SecretStoreError> {
                self.0.resolve(key)
            }
            fn exists(&self, key: &str) -> Result<bool, SecretStoreError> {
                self.0.exists(key)
            }
            fn delete(&self, _: &str) -> Result<(), SecretStoreError> {
                self.0.deletions.fetch_add(1, Ordering::SeqCst);
                Err(SecretStoreError::failure_for_test())
            }
        }
        let state = CloudState::with_origin("http://127.0.0.1:9");
        let secrets = DeleteFailure(MemorySecrets::new());
        store_login_session(&state, &secrets, &stored_test_session()).unwrap();
        let lease = room_account_lease(&state, &secrets, 7).unwrap();
        secrets.set(ACCOUNT_SESSION_REF, "{corrupt").unwrap();

        // The legacy cache projection means no usable account, not successful deletion.
        assert!(cloud_cached_account(&state, &secrets).unwrap().is_none());
        assert!(lease.cancel.is_cancelled());
        assert_eq!(secrets.0.deletions.load(Ordering::SeqCst), 1);
        assert_eq!(
            secrets.resolve(ACCOUNT_SESSION_REF).unwrap().as_deref(),
            Some("{corrupt")
        );
        assert_eq!(
            room_account_lease(&state, &secrets, 7).err().unwrap().code,
            CloudErrorCode::NotAuthenticated
        );
    }

    #[test]
    fn cached_account_projects_only_public_summary_fields() {
        let state = CloudState::with_origin("http://127.0.0.1:9");
        // cached-first 启动身份：无会话 → None；有会话 → 只给公开摘要，
        // cookie 等可重放凭据绝不离开 native。
        let secrets = MemorySecrets::new();
        assert!(cloud_cached_account(&state, &secrets).unwrap().is_none());

        store_session(&secrets, &stored_test_session()).unwrap();
        let cached = cloud_cached_account(&state, &secrets)
            .unwrap()
            .expect("stored session");
        assert_eq!(cached.account.username, "homura");
        assert_eq!(cached.account.user_id, 7);
        assert_eq!(
            cached.session_expires_at.as_deref(),
            Some("2026-10-12T00:00:00Z")
        );

        let wire = serde_json::to_value(&cached).unwrap();
        assert_eq!(wire["account"]["username"].as_str(), Some("homura"));
        assert_eq!(
            wire["sessionExpiresAt"].as_str(),
            Some("2026-10-12T00:00:00Z")
        );
        for marker in ["cookie", "token", "verifier", "grant"] {
            assert!(
                !wire.to_string().to_lowercase().contains(marker),
                "cached projection must not leak {marker}"
            );
        }
    }

    #[test]
    fn me_profile_projects_bounded_public_fields() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            store_session(&secrets, &stored_test_session()).unwrap();

            let profile = cloud_me_profile(&state, &secrets).await.unwrap();
            // `userId` 取自本地凭据而非响应体：renderer 的 stale-response
            // fence 依赖它核对请求目标。
            assert_eq!(profile.user_id, 7);
            assert_eq!(profile.signature.as_deref(), Some("圆焰"));
            assert_eq!(
                profile.avatar_data_url.as_deref(),
                Some("data:image/webp;base64,QUJD")
            );
            // 会话 cookie 由 native 注入固定路由；renderer 从未经手。
            let head = server.last_me_profile_head.lock().unwrap().clone().unwrap();
            assert!(head.to_lowercase().contains("cookie:"));
            assert!(head.contains("better-auth.session_token=native.tok"));
        });
    }

    #[test]
    fn me_profile_requires_session_and_401_reports_without_deleting_credentials() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();

            // 无会话：fail closed，不产生网络请求。
            let error = cloud_me_profile(&state, &secrets).await.unwrap_err();
            assert_eq!(error.code, CloudErrorCode::NotAuthenticated);
            assert!(server.last_me_profile_head.lock().unwrap().is_none());

            // 资料 401 只报告，由 renderer 核对 owner 后请求当前会话验证。
            store_session(&secrets, &stored_test_session()).unwrap();
            *server.me_profile_override.lock().unwrap() =
                Some((401, r#"{"error":"unauthorized"}"#.to_string()));
            let error = cloud_me_profile(&state, &secrets).await.unwrap_err();
            assert_eq!(error.code, CloudErrorCode::NotAuthenticated);
            assert!(secrets.exists(ACCOUNT_SESSION_REF).unwrap());
        });
    }

    #[test]
    fn me_profile_rejects_oversize_and_non_webp_avatar() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            store_session(&secrets, &stored_test_session()).unwrap();

            // 服务端只产出 `data:image/webp;base64,*`：其余 data URL
            // （含同为图片族的 png）一律 invalid-response。
            for avatar in [
                "data:text/html;base64,PGI+",
                "data:image/png;base64,iVBORw0KGgo=",
                "data:image/webp;base64,",
            ] {
                *server.me_profile_override.lock().unwrap() = Some((
                    200,
                    format!(r#"{{"success":true,"profile":{{"avatarDataUrl":"{avatar}"}}}}"#),
                ));
                let error = cloud_me_profile(&state, &secrets).await.unwrap_err();
                assert_eq!(error.code, CloudErrorCode::InvalidResponse, "{avatar}");
            }

            // 越界正文同上。
            *server.me_profile_override.lock().unwrap() =
                Some((200, "x".repeat(ME_PROFILE_RESPONSE_MAX_BYTES + 8)));
            let error = cloud_me_profile(&state, &secrets).await.unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidResponse);
        });
    }

    fn signature_fixture() -> serde_json::Value {
        serde_json::from_str(include_str!(
            "../../../../packages/contracts/fixtures/desktop-profile-signature.json"
        ))
        .unwrap()
    }

    #[test]
    fn profile_signature_request_matches_shared_fixture() {
        let fixture = signature_fixture();
        assert_eq!(
            fixture["maxLength"].as_u64(),
            Some(PROFILE_SIGNATURE_MAX_LENGTH as u64)
        );
        for case in fixture["validRequests"].as_array().unwrap() {
            let request: CloudSaveSignatureRequest =
                serde_json::from_value(case["input"].clone()).unwrap();
            assert_eq!(
                request.normalized_signature().unwrap(),
                case["normalizedSignature"].as_str().unwrap()
            );
        }
        for encoded in fixture["invalidRequestJson"].as_array().unwrap() {
            let encoded = encoded.as_str().unwrap();
            let result = serde_json::from_str::<CloudSaveSignatureRequest>(encoded);
            assert!(
                result.is_err() || result.unwrap().normalized_signature().is_err(),
                "{encoded}"
            );
        }
    }

    #[test]
    fn profile_signature_confirmation_matches_shared_fixture() {
        let fixture = signature_fixture();
        for expected in fixture["validResults"].as_array().unwrap() {
            let server_body = serde_json::json!({
                "success": true,
                "profile": { "signature": expected["signature"], "ignoredServerField": "not projected" }
            });
            let result = CloudSaveSignatureResult {
                user_id: expected["userId"].as_u64().unwrap(),
                signature: confirmed_signature(&server_body).unwrap(),
            };
            assert_eq!(serde_json::to_value(result).unwrap(), *expected);
        }
        for encoded in fixture["invalidServerResponseJson"].as_array().unwrap() {
            let encoded = encoded.as_str().unwrap();
            let result = serde_json::from_str::<serde_json::Value>(encoded);
            assert!(
                result.is_err() || confirmed_signature(&result.unwrap()).is_err(),
                "{encoded}"
            );
        }
    }

    fn signature_request(signature: &str) -> CloudSaveSignatureRequest {
        CloudSaveSignatureRequest {
            expected_user_id: 7,
            signature: signature.to_string(),
        }
    }

    #[test]
    fn profile_signature_put_is_fixed_authenticated_and_server_confirmed() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            store_session(&secrets, &stored_test_session()).unwrap();
            for (input, normalized, canonical) in [
                ("draft\r\nvalue", "draft\nvalue", "server canonical"),
                ("", "", ""),
            ] {
                *server.me_profile_override.lock().unwrap() = Some((200, serde_json::json!({
                    "success": true, "profile": { "signature": canonical, "cookie": "must not escape" }
                }).to_string()));
                let result = cloud_save_me_profile_signature(&state, &secrets, signature_request(input)).await.unwrap();
                assert_eq!(serde_json::to_value(result).unwrap(), serde_json::json!({"userId": 7, "signature": canonical}));
                let head = server.last_me_profile_head.lock().unwrap().clone().unwrap();
                assert!(head.starts_with("PUT /api/me/profile HTTP/1.1"));
                assert!(head.to_ascii_lowercase().contains("cookie: better-auth.session_token=native.tok"));
                assert!(head.to_ascii_lowercase().contains("content-type: application/json"));
                assert_eq!(*server.last_me_profile_body.lock().unwrap(), Some(serde_json::json!({"signature": normalized})));
            }
            assert_eq!(server.me_profile_count.load(std::sync::atomic::Ordering::SeqCst), 2);
        });
    }

    #[test]
    fn profile_signature_no_session_wrong_account_and_oversize_never_send() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let error =
                cloud_save_me_profile_signature(&state, &secrets, signature_request("draft"))
                    .await
                    .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::NotAuthenticated);
            store_session(&secrets, &stored_test_session()).unwrap();
            let mut wrong_account = signature_request("draft");
            wrong_account.expected_user_id = 8;
            let error = cloud_save_me_profile_signature(&state, &secrets, wrong_account)
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::NotAuthenticated);
            let error = cloud_save_me_profile_signature(
                &state,
                &secrets,
                signature_request(&"😀".repeat(61)),
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);
            assert_eq!(
                server
                    .me_profile_count
                    .load(std::sync::atomic::Ordering::SeqCst),
                0
            );
        });
    }

    #[test]
    fn profile_signature_errors_never_fake_success_retry_or_clear_credentials() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            store_session(&secrets, &stored_test_session()).unwrap();
            let cases = [
                (401, "{}".to_string(), CloudErrorCode::NotAuthenticated),
                (429, "{}".to_string(), CloudErrorCode::ServerUnavailable),
                (503, "{}".to_string(), CloudErrorCode::ServerUnavailable),
                (302, "{}".to_string(), CloudErrorCode::ServerUnavailable),
                (
                    200,
                    r#"{"success":false,"profile":{"signature":"unsaved"}}"#.to_string(),
                    CloudErrorCode::InvalidResponse,
                ),
                (
                    200,
                    r#"{"success":true,"profile":{}}"#.to_string(),
                    CloudErrorCode::InvalidResponse,
                ),
                (
                    200,
                    r#"{"success":true,"profile":{"signature":null}}"#.to_string(),
                    CloudErrorCode::InvalidResponse,
                ),
                (
                    200,
                    r#"{"success":true,"profile":{"signature":"\ud800"}}"#.to_string(),
                    CloudErrorCode::InvalidResponse,
                ),
                (
                    200,
                    "x".repeat(ME_PROFILE_RESPONSE_MAX_BYTES + 1),
                    CloudErrorCode::InvalidResponse,
                ),
            ];
            for (index, (status, body, code)) in cases.into_iter().enumerate() {
                *server.me_profile_override.lock().unwrap() = Some((status, body));
                let error =
                    cloud_save_me_profile_signature(&state, &secrets, signature_request("draft"))
                        .await
                        .unwrap_err();
                assert_eq!(error.code, code, "status {status}");
                assert_eq!(
                    server
                        .me_profile_count
                        .load(std::sync::atomic::Ordering::SeqCst),
                    index + 1,
                    "no write retry or redirect"
                );
                assert_eq!(load_session(&secrets).unwrap().unwrap().account.user_id, 7);
            }
        });
    }

    #[test]
    fn profile_signature_late_success_keeps_initiator_and_late_401_keeps_new_session() {
        rt().block_on(async {
            for status in [200, 401] {
                let server = spawn_mock_server();
                let state = CloudState::with_origin(&server.origin);
                let secrets = MemorySecrets::new();
                store_session(&secrets, &stored_test_session()).unwrap();
                *server.me_profile_override.lock().unwrap() = Some((
                    status,
                    r#"{"success":true,"profile":{"signature":"A confirmed"}}"#.to_string(),
                ));
                let (release, wait) = std::sync::mpsc::channel();
                *server.me_profile_reply_gate.lock().unwrap() = Some(wait);
                let change_account = async {
                    tokio::time::timeout(Duration::from_secs(3), async {
                        while server.last_me_profile_head.lock().unwrap().is_none() {
                            tokio::time::sleep(Duration::from_millis(5)).await;
                        }
                    })
                    .await
                    .expect("request should be in flight");
                    let mut next = stored_test_session();
                    next.account.user_id = 8;
                    next.cookie = "better-auth.session_token=account-B".to_string();
                    store_session(&secrets, &next).unwrap();
                    release.send(()).unwrap();
                };
                let (result, ()) = tokio::join!(
                    cloud_save_me_profile_signature(&state, &secrets, signature_request("A draft")),
                    change_account,
                );
                if status == 200 {
                    assert_eq!(
                        serde_json::to_value(result.unwrap()).unwrap(),
                        serde_json::json!({"userId": 7, "signature": "A confirmed"})
                    );
                } else {
                    assert_eq!(result.unwrap_err().code, CloudErrorCode::NotAuthenticated);
                }
                let current = load_session(&secrets).unwrap().unwrap();
                assert_eq!(current.account.user_id, 8);
                assert_eq!(current.cookie, "better-auth.session_token=account-B");
                assert_eq!(
                    server
                        .me_profile_count
                        .load(std::sync::atomic::Ordering::SeqCst),
                    1
                );
            }
        });
    }

    #[test]
    fn profile_signature_network_error_preserves_session() {
        rt().block_on(async {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            drop(listener);
            let state = CloudState::with_origin(&origin);
            let secrets = MemorySecrets::new();
            store_session(&secrets, &stored_test_session()).unwrap();
            let error =
                cloud_save_me_profile_signature(&state, &secrets, signature_request("draft"))
                    .await
                    .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::NetworkError);
            assert_eq!(load_session(&secrets).unwrap().unwrap().account.user_id, 7);
        });
    }

    /// fixture 一致性门禁：路径/协议常量与 `desktop-cloud.json` 同源。
    #[test]
    fn protocol_constants_match_shared_fixture() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../packages/contracts/fixtures/desktop-cloud.json"
        ))
        .expect("shared fixture must be valid JSON");

        assert_eq!(fixture["protocolVersion"].as_str(), Some(PROTOCOL_VERSION));
        assert_eq!(fixture["paths"]["authorize"].as_str(), Some(AUTHORIZE_PATH));
        assert_eq!(fixture["paths"]["exchange"].as_str(), Some(EXCHANGE_PATH));
        assert_eq!(
            fixture["paths"]["getSession"].as_str(),
            Some(GET_SESSION_PATH)
        );
        assert_eq!(fixture["paths"]["signOut"].as_str(), Some(SIGN_OUT_PATH));
        assert_eq!(
            fixture["paths"]["meProfile"].as_str(),
            Some(ME_PROFILE_PATH)
        );
        assert_eq!(
            fixture["paths"]["meProfileAvatar"].as_str(),
            Some(ME_PROFILE_AVATAR_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedDrReadiness"].as_str(),
            Some(DR_READINESS_PATH)
        );
        assert_eq!(
            fixture["paths"]["loopbackCallback"].as_str(),
            Some(LOOPBACK_CALLBACK_PATH)
        );
        assert_eq!(fixture["limits"]["grantTtlSeconds"].as_u64(), Some(120));
        assert_eq!(
            fixture["paths"]["hostedGenerateDetailsStream"].as_str(),
            Some(HOSTED_GENERATE_DETAILS_STREAM_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateDetails"].as_str(),
            Some(HOSTED_GENERATE_DETAILS_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateCanshouStream"].as_str(),
            Some(HOSTED_GENERATE_CANSHOU_STREAM_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateCanshou"].as_str(),
            Some(HOSTED_GENERATE_CANSHOU_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateFreeStream"].as_str(),
            Some(HOSTED_GENERATE_FREE_STREAM_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateFree"].as_str(),
            Some(HOSTED_GENERATE_FREE_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateScenarioStream"].as_str(),
            Some(HOSTED_GENERATE_SCENARIO_STREAM_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateScenario"].as_str(),
            Some(HOSTED_GENERATE_SCENARIO_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateCreatorStream"].as_str(),
            Some(HOSTED_GENERATE_CREATOR_STREAM_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateCreator"].as_str(),
            Some(HOSTED_GENERATE_CREATOR_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateSublimationStream"].as_str(),
            Some(HOSTED_GENERATE_SUBLIMATION_STREAM_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateSublimation"].as_str(),
            Some(HOSTED_GENERATE_SUBLIMATION_PATH)
        );
        let event_names: Vec<&str> = fixture["hostedGenerationEventNames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect();
        for name in HOSTED_EVENT_NAMES {
            assert!(event_names.contains(name), "fixture 缺少事件名 {name}");
        }
        assert_eq!(event_names.len(), HOSTED_EVENT_NAMES.len());

        // 流式路由白名单与 fixture `hostedGenerationRouteIds` 同源对拍。
        let stream_routes: Vec<&str> = fixture["hostedGenerationRouteIds"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect();
        assert_eq!(stream_routes, HOSTED_STREAM_ROUTES);

        assert_eq!(
            fixture["paths"]["hostedGenerateName"].as_str(),
            Some(HOSTED_GENERATE_NAME_PATH)
        );
        assert_eq!(
            fixture["paths"]["hostedGenerateRpgBlueprint"].as_str(),
            hosted_json_path(HOSTED_ROUTE_RPG)
        );
        // 非流式路由白名单与 fixture `hostedJsonRouteIds` 同源对拍。
        let json_routes: Vec<&str> = fixture["hostedJsonRouteIds"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect();
        assert_eq!(json_routes, HOSTED_JSON_ROUTES);

        // 按路由请求体预算与 fixture `hostedBodyLimits` 同源对拍（G2-r1）。
        let body_limits = &fixture["hostedBodyLimits"];
        assert_eq!(
            body_limits["defaultMaxBytes"].as_u64(),
            Some(HOSTED_BODY_DEFAULT_MAX_BYTES as u64)
        );
        let route_limits = body_limits["routeMaxBytes"]
            .as_object()
            .expect("fixture hostedBodyLimits.routeMaxBytes must be an object");
        for (route_id, limit) in route_limits {
            assert_eq!(
                hosted_body_max_bytes(route_id) as u64,
                limit.as_u64().unwrap(),
                "路由 {route_id} 的请求体上限与 fixture 不一致"
            );
        }
        // 未列入放宽表的路由一律回落默认值。
        assert_eq!(
            hosted_body_max_bytes(HOSTED_ROUTE_DETAILS),
            HOSTED_BODY_DEFAULT_MAX_BYTES
        );
        assert_eq!(
            hosted_body_max_bytes(HOSTED_ROUTE_SCENARIO_STREAM),
            HOSTED_BODY_DEFAULT_MAX_BYTES
        );

        // Rust `CloudErrorCode` 全量序列化值与共享 contract 错误码枚举逐一相等——
        // 防止两侧各自手抄一份列表发生漂移。
        let rust_codes: Vec<String> = [
            CloudErrorCode::NotAuthenticated,
            CloudErrorCode::Forbidden,
            CloudErrorCode::NotFound,
            CloudErrorCode::ResponseTooLarge,
            CloudErrorCode::FlowNotFound,
            CloudErrorCode::FlowInProgress,
            CloudErrorCode::Cancelled,
            CloudErrorCode::CancelledBeforeDispatch,
            CloudErrorCode::Timeout,
            CloudErrorCode::StateMismatch,
            CloudErrorCode::ProtocolMismatch,
            CloudErrorCode::NetworkError,
            CloudErrorCode::ServerUnavailable,
            CloudErrorCode::InvalidResponse,
            CloudErrorCode::StorageUnavailable,
            CloudErrorCode::InvalidRequest,
            CloudErrorCode::InternalError,
        ]
        .iter()
        .map(|code| {
            serde_json::to_value(code)
                .unwrap()
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect();
        let fixture_codes: Vec<String> = fixture["ipcErrorCodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap().to_string())
            .collect();
        assert_eq!(rust_codes, fixture_codes);

        // 数据卡库路由表与 fixture `cardLibrary.routes` 同源对拍：route id、
        // method、path、凭据语义四项都必须逐一相等，任一侧漂移即失败。
        let fixture_routes = fixture["cardLibrary"]["routes"]
            .as_object()
            .expect("fixture cardLibrary.routes must be an object");
        assert_eq!(
            fixture_routes.len(),
            CARD_LIBRARY_ROUTES.len(),
            "卡库路由表与 fixture 条目数不一致"
        );
        for route in CARD_LIBRARY_ROUTES {
            let entry = &fixture_routes[route.id];
            assert!(
                entry.is_object(),
                "fixture 缺少卡库路由 {id}",
                id = route.id
            );
            assert_eq!(
                entry["method"].as_str(),
                Some(route.method.as_str()),
                "卡库路由 {id} method 不一致",
                id = route.id
            );
            assert_eq!(
                entry["path"].as_str(),
                Some(route.path),
                "卡库路由 {id} path 不一致",
                id = route.id
            );
            let expected_auth = match route.auth {
                CloudRouteAuth::Required => "required",
                CloudRouteAuth::Optional => "optional",
                CloudRouteAuth::Anonymous => "anonymous",
            };
            assert_eq!(
                entry["auth"].as_str(),
                Some(expected_auth),
                "卡库路由 {id} 凭据语义不一致",
                id = route.id
            );
        }

        // 消息路由表与 fixture `messages.routes` 同源对拍（D5.1d-1）。
        let message_routes = fixture["messages"]["routes"]
            .as_object()
            .expect("fixture messages.routes must be an object");
        assert_eq!(
            message_routes.len(),
            MESSAGES_ROUTES.len(),
            "消息路由表与 fixture 条目数不一致"
        );
        for route in MESSAGES_ROUTES {
            let entry = &message_routes[route.id];
            assert!(
                entry.is_object(),
                "fixture 缺少消息路由 {id}",
                id = route.id
            );
            assert_eq!(
                entry["method"].as_str(),
                Some(route.method.as_str()),
                "消息路由 {id} method 不一致",
                id = route.id
            );
            assert_eq!(
                entry["path"].as_str(),
                Some(route.path),
                "消息路由 {id} path 不一致",
                id = route.id
            );
            let expected_auth = match route.auth {
                CloudRouteAuth::Required => "required",
                CloudRouteAuth::Optional => "optional",
                CloudRouteAuth::Anonymous => "anonymous",
            };
            assert_eq!(
                entry["auth"].as_str(),
                Some(expected_auth),
                "消息路由 {id} 凭据语义不一致",
                id = route.id
            );
        }

        // K1 公开持久缓存判定常量与 fixture `cardLibrary.publicReadCache`
        // 同源对拍：来源路由、存储许可 token、撤回状态码/稳定错误码与投影
        // 白名单——两侧任一侧漂移即失败。
        let cache_fixture = &fixture["cardLibrary"]["publicReadCache"];
        assert_eq!(
            cache_fixture["sourceRouteId"].as_str(),
            Some(PUBLIC_READ_CARDS_ROUTE_ID)
        );
        assert_eq!(
            cache_fixture["requiredCacheControlToken"].as_str(),
            Some("public")
        );
        let forbidden: Vec<&str> = cache_fixture["forbiddenCacheControlTokens"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect();
        assert_eq!(forbidden, ["no-store", "private", "no-cache"]);
        assert_eq!(cache_fixture["withdrawalStatus"].as_u64(), Some(404));
        assert_eq!(
            cache_fixture["withdrawalErrorCode"].as_str(),
            Some(crate::public_cache::WITHDRAWAL_ERROR_CODE)
        );
        let summary_fields: Vec<&str> = cache_fixture["summaryFields"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect();
        assert_eq!(summary_fields, crate::public_cache::SUMMARY_FIELDS);
        let card_fields: Vec<&str> = cache_fixture["cardFields"]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect();
        assert_eq!(card_fields, crate::public_cache::CARD_FIELDS);
    }

    /* ── hosted 生成适配 ─────────────────────────────────────────────── */

    struct VecSink {
        events: Mutex<Vec<HostedSseEvent>>,
    }

    impl VecSink {
        fn new() -> Self {
            Self {
                events: Mutex::new(Vec::new()),
            }
        }
    }

    impl HostedEventSink for VecSink {
        fn send(&self, event: HostedSseEvent) -> Result<(), ()> {
            self.events.lock().map_err(|_| ())?.push(event);
            Ok(())
        }
    }

    fn hosted_request() -> CloudHostedGenerateRequest {
        CloudHostedGenerateRequest {
            request_id: "req-1".to_string(),
            route_id: HOSTED_ROUTE_DETAILS_STREAM.to_string(),
            body: serde_json::json!({"answers": [{"questionId": "q1", "answer": "a"}]}),
            system_config: None,
            preset_config: None,
        }
    }

    /// 完整登录链路里重复 await 的竞态：第二次 await 只应得到 FlowInProgress，
    /// 不得把仍在进行的 flow 从注册表删掉（后续 cancel 必须仍然找得到它）。
    #[test]
    fn duplicate_await_keeps_flow_cancellable() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let begin = cloud_login_begin(&state).await.unwrap();

            let (first_outcome, second_result, _) = tokio::join!(
                cloud_login_await(&state, &begin.flow_id, &secrets),
                async {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    cloud_login_await(&state, &begin.flow_id, &secrets).await
                },
                async {
                    tokio::time::sleep(Duration::from_millis(80)).await;
                    assert!(
                        cloud_login_cancel(&state, &begin.flow_id),
                        "重复 await 不得移除仍可取消的 flow"
                    );
                }
            );
            assert_eq!(
                second_result.unwrap_err().code,
                CloudErrorCode::FlowInProgress
            );
            match first_outcome.unwrap() {
                CloudLoginOutcome::Cancelled => {}
                other => panic!("expected cancelled outcome, got {other:?}"),
            }
        });
    }

    #[test]
    fn hosted_body_injection_guards() {
        // renderer 预置 customProvider → 拒绝（native 是唯一注入方）。
        let mut smuggled = hosted_request();
        smuggled.body = serde_json::json!({
            "answers": [],
            "customProvider": {"providerId": "deepseek", "apiKey": "stolen"}
        });
        let error = build_hosted_request_body(&smuggled).unwrap_err();
        assert_eq!(error.code, CloudErrorCode::InvalidRequest);

        // body 必须是 JSON 对象。
        let mut non_object = hosted_request();
        non_object.body = serde_json::json!("not-an-object");
        assert_eq!(
            build_hosted_request_body(&non_object).unwrap_err().code,
            CloudErrorCode::InvalidRequest
        );

        // body 序列化超限 → 拒绝（bounded input，不依赖 renderer schema）。
        let mut oversized = hosted_request();
        oversized.body = serde_json::json!({"pad": "x".repeat(HOSTED_BODY_DEFAULT_MAX_BYTES)});
        assert_eq!(
            build_hosted_request_body(&oversized).unwrap_err().code,
            CloudErrorCode::InvalidRequest
        );

        // 分路由预算（G2-r1）：free 附件路由获 1 MiB，不影响问卷默认预算。
        let mut free_request = hosted_request();
        free_request.route_id = HOSTED_ROUTE_FREE.to_string();
        free_request.body = serde_json::json!({"pad": "x".repeat(300 * 1024)});
        assert!(build_hosted_request_body(&free_request).is_ok());

        let mut free_oversized = hosted_request();
        free_oversized.route_id = HOSTED_ROUTE_FREE_STREAM.to_string();
        free_oversized.body = serde_json::json!({"pad": "x".repeat(HOSTED_BODY_FREE_MAX_BYTES)});
        assert_eq!(
            build_hosted_request_body(&free_oversized).unwrap_err().code,
            CloudErrorCode::InvalidRequest
        );

        // 系统默认通道：不携带 customProvider，业务字段原样保留。
        let body = build_hosted_request_body(&hosted_request()).unwrap();
        assert!(!body.as_object().unwrap().contains_key("customProvider"));
        assert!(body["answers"].is_array());
    }

    /// 「使用系统默认配置」通道的非秘密偏好（D5.1-AIP-r1）：
    /// `systemConfig` → `customProvider:{providerId:'system'}` 注入，
    /// 折叠语义与 Web `buildCustomProviderPayload` 一致。
    #[test]
    fn hosted_system_config_injects_system_custom_provider() {
        // 显式非默认系统模型 → 注入 customProvider（apiKey 固定空串）。
        let mut explicit = hosted_request();
        explicit.system_config = Some(CloudHostedSystemConfig {
            model_id: Some("glm-5.3-flash".to_string()),
            generation_overrides: None,
        });
        let body = build_hosted_request_body(&explicit).unwrap();
        let custom_provider = &body["customProvider"];
        assert_eq!(custom_provider["providerId"], "system");
        assert_eq!(custom_provider["modelId"], "glm-5.3-flash");
        assert_eq!(custom_provider["apiKey"], "");
        assert!(custom_provider.get("generationOverrides").is_none());
        assert!(body["answers"].is_array());

        // 'default' + 生成覆盖 → 仍注入（服务器需要看到覆盖项）。
        let mut with_overrides = hosted_request();
        with_overrides.system_config = Some(CloudHostedSystemConfig {
            model_id: Some("default".to_string()),
            generation_overrides: Some(serde_json::json!({
                "temperature": 0.4,
                "maxOutputTokens": 1024,
            })),
        });
        let body = build_hosted_request_body(&with_overrides).unwrap();
        let custom_provider = &body["customProvider"];
        assert_eq!(custom_provider["providerId"], "system");
        assert_eq!(custom_provider["modelId"], "default");
        assert_eq!(custom_provider["generationOverrides"]["temperature"], 0.4);

        // Web 折叠：'default' + 无覆盖 → 不注入；空对象视同无覆盖。
        let mut folded = hosted_request();
        folded.system_config = Some(CloudHostedSystemConfig {
            model_id: Some("default".to_string()),
            generation_overrides: None,
        });
        assert!(!build_hosted_request_body(&folded).unwrap()["customProvider"].is_object());
        folded.system_config = Some(CloudHostedSystemConfig {
            model_id: None,
            generation_overrides: Some(serde_json::json!({})),
        });
        assert!(!build_hosted_request_body(&folded).unwrap()["customProvider"].is_object());

        // 形状校验：控制字符/超长/非对象覆盖在 native 侧拒绝；
        // 模型是否在系统清单内由服务端裁决，native 不复制目录。
        let mut bad_model = hosted_request();
        bad_model.system_config = Some(CloudHostedSystemConfig {
            model_id: Some("m\nx".to_string()),
            generation_overrides: None,
        });
        assert_eq!(
            build_hosted_request_body(&bad_model).unwrap_err().code,
            CloudErrorCode::InvalidRequest
        );
        let mut long_model = hosted_request();
        long_model.system_config = Some(CloudHostedSystemConfig {
            model_id: Some("m".repeat(257)),
            generation_overrides: None,
        });
        assert_eq!(
            build_hosted_request_body(&long_model).unwrap_err().code,
            CloudErrorCode::InvalidRequest
        );
        let mut bad_overrides = hosted_request();
        bad_overrides.system_config = Some(CloudHostedSystemConfig {
            model_id: None,
            generation_overrides: Some(serde_json::json!("flat")),
        });
        assert_eq!(
            build_hosted_request_body(&bad_overrides).unwrap_err().code,
            CloudErrorCode::InvalidRequest
        );
    }

    /// `systemConfig` 自身同样受 `deny_unknown_fields` 约束：
    /// 凭据字段在嵌套对象里也没有生存空间。
    #[test]
    fn hosted_system_config_denies_unknown_and_credential_fields() {
        let with_api_key = serde_json::json!({
            "requestId": "req-1",
            "routeId": HOSTED_ROUTE_DETAILS_STREAM,
            "body": {"answers": []},
            "systemConfig": {
                "modelId": "glm-5.3-flash",
                "apiKey": "sk-smuggled"
            }
        });
        assert!(serde_json::from_value::<CloudHostedGenerateRequest>(with_api_key).is_err());

        let with_provider_id = serde_json::json!({
            "requestId": "req-1",
            "routeId": HOSTED_ROUTE_DETAILS_STREAM,
            "body": {"answers": []},
            "systemConfig": {
                "modelId": "glm-5.3-flash",
                "providerId": "deepseek"
            }
        });
        assert!(serde_json::from_value::<CloudHostedGenerateRequest>(with_provider_id).is_err());

        // 顶层凭据字段继续被拒（既有边界不回退）。
        let with_top_level = serde_json::json!({
            "requestId": "req-1",
            "routeId": HOSTED_ROUTE_DETAILS_STREAM,
            "body": {"answers": []},
            "providerId": "deepseek",
            "apiKey": "sk-smuggled"
        });
        assert!(serde_json::from_value::<CloudHostedGenerateRequest>(with_top_level).is_err());
    }

    /// BYOK 仅由 presetConfig 选择，任意秘密引用仍在 IPC 反序列化阶段拒绝。
    #[test]
    fn hosted_request_denies_credential_fields() {
        let with_byok = serde_json::json!({
            "requestId": "req-1",
            "routeId": HOSTED_ROUTE_DETAILS_STREAM,
            "body": {"answers": []},
            "byok": {
                "providerId": "deepseek",
                "modelId": "deepseek-v4-flash",
                "secretRef": "provider-key:abc"
            }
        });
        assert!(serde_json::from_value::<CloudHostedGenerateRequest>(with_byok).is_err());

        let with_secret_ref = serde_json::json!({
            "requestId": "req-1",
            "routeId": HOSTED_ROUTE_DETAILS_STREAM,
            "body": {"answers": []},
            "secretRef": "provider-key:abc"
        });
        assert!(serde_json::from_value::<CloudHostedGenerateRequest>(with_secret_ref).is_err());
    }

    /// `generationOverrides` 严格受检（D5.1-AIP-r1-r1）：strict 对象、
    /// 字段类型/范围/大小由 native 独立复核——绕过 renderer schema 的
    /// IPC 调用必须在 native 侧 fail-closed。
    #[test]
    fn hosted_generation_overrides_strict_validation() {
        let assert_rejected = |overrides: serde_json::Value| {
            let mut request = hosted_request();
            request.system_config = Some(CloudHostedSystemConfig {
                model_id: None,
                generation_overrides: Some(overrides),
            });
            assert_eq!(
                build_hosted_request_body(&request).unwrap_err().code,
                CloudErrorCode::InvalidRequest,
            );
        };

        // 未知字段（strict：白名单外一律拒绝，含凭据走私）。
        assert_rejected(serde_json::json!({"temperature": 0.4, "apiKey": "sk"}));
        assert_rejected(serde_json::json!({"effort": "high"}));
        assert_rejected(serde_json::json!({"temperature": 0.4, "extra": {"nested": []}}));
        // 非对象。
        assert_rejected(serde_json::json!("flat"));
        assert_rejected(serde_json::json!([{"temperature": 0.4}]));
        // 类型错误：数字字段给字符串/布尔、显式 null（与缺省不同待遇）。
        assert_rejected(serde_json::json!({"temperature": "hot"}));
        assert_rejected(serde_json::json!({"temperature": true}));
        assert_rejected(serde_json::json!({"temperature": null}));
        assert_rejected(serde_json::json!({"maxOutputTokens": "1024"}));
        assert_rejected(serde_json::json!({"maxOutputTokens": null}));
        // 数值越界：maxOutputTokens 必须 1..=1_000_000 整数；temperature >= 0 有限。
        assert_rejected(serde_json::json!({"maxOutputTokens": 0}));
        assert_rejected(serde_json::json!({"maxOutputTokens": -5}));
        assert_rejected(serde_json::json!({"maxOutputTokens": 1_000_001}));
        assert_rejected(serde_json::json!({"maxOutputTokens": 1.5}));
        assert_rejected(serde_json::json!({"temperature": -0.1}));
        // thinking 子对象：strict + mode 必填三选一 + effort 仅 enabled。
        assert_rejected(serde_json::json!({"thinking": "enabled"}));
        assert_rejected(serde_json::json!({"thinking": {"mode": "turbo"}}));
        assert_rejected(serde_json::json!({"thinking": {}}));
        assert_rejected(serde_json::json!({"thinking": {"mode": null}}));
        assert_rejected(serde_json::json!({"thinking": {"mode": "enabled", "effort": "extreme"}}));
        assert_rejected(serde_json::json!({"thinking": {"mode": "enabled", "effort": null}}));
        assert_rejected(serde_json::json!({"thinking": {"mode": "default", "effort": "low"}}));
        assert_rejected(serde_json::json!({"thinking": {"mode": "disabled", "effort": "max"}}));
        assert_rejected(serde_json::json!({"thinking": {"mode": "enabled", "extra": 1}}));
        // 超长原始载荷（strict 之前先有界）。
        assert_rejected(
            serde_json::json!({"thinking": {"mode": "enabled", "note": "x".repeat(HOSTED_GENERATION_OVERRIDES_MAX_BYTES)}}),
        );
        assert_rejected(
            serde_json::json!({"pad": "x".repeat(HOSTED_GENERATION_OVERRIDES_MAX_BYTES)}),
        );

        // 合法覆盖原样注入并规范化（整数值浮点字面量按整数处理）。
        let mut ok = hosted_request();
        ok.system_config = Some(CloudHostedSystemConfig {
            model_id: None,
            generation_overrides: Some(serde_json::json!({
                "temperature": 0.7,
                "maxOutputTokens": 1024,
                "thinking": {"mode": "enabled", "effort": "high"},
            })),
        });
        let provider = build_hosted_request_body(&ok).unwrap()["customProvider"].clone();
        assert_eq!(provider["generationOverrides"]["temperature"], 0.7);
        assert_eq!(provider["generationOverrides"]["maxOutputTokens"], 1024);
        assert_eq!(
            provider["generationOverrides"]["thinking"]["mode"],
            "enabled"
        );
        assert_eq!(
            provider["generationOverrides"]["thinking"]["effort"],
            "high"
        );

        // 合法子集：enabled 无 effort、default/disabled 无 effort。
        let mut thin = hosted_request();
        thin.system_config = Some(CloudHostedSystemConfig {
            model_id: None,
            generation_overrides: Some(serde_json::json!({"thinking": {"mode": "disabled"}})),
        });
        let provider = build_hosted_request_body(&thin).unwrap()["customProvider"].clone();
        assert_eq!(
            provider["generationOverrides"]["thinking"]["mode"],
            "disabled"
        );

        // 顶层 optional 字段显式 null 按类型错误拒绝（契约 `.optional()` ≠ `null`）。
        let null_overrides = serde_json::json!({
            "requestId": "req-1",
            "routeId": HOSTED_ROUTE_DETAILS_STREAM,
            "body": {"answers": []},
            "systemConfig": {"modelId": "glm-5.3-flash", "generationOverrides": null}
        });
        assert!(serde_json::from_value::<CloudHostedGenerateRequest>(null_overrides).is_err());
        let null_system_config = serde_json::json!({
            "requestId": "req-1",
            "routeId": HOSTED_ROUTE_DETAILS_STREAM,
            "body": {"answers": []},
            "systemConfig": null
        });
        assert!(serde_json::from_value::<CloudHostedGenerateRequest>(null_system_config).is_err());
        // 空 systemConfig 合法（全字段缺省 → 无注入）。
        let empty_config = serde_json::json!({
            "requestId": "req-1",
            "routeId": HOSTED_ROUTE_DETAILS_STREAM,
            "body": {"answers": []},
            "systemConfig": {}
        });
        assert!(serde_json::from_value::<CloudHostedGenerateRequest>(empty_config).is_ok());
        // 空字符串 modelId 按契约 min(1) 拒绝（而非静默折叠为 default）。
        let mut empty_model = hosted_request();
        empty_model.system_config = Some(CloudHostedSystemConfig {
            model_id: Some("  ".to_string()),
            generation_overrides: None,
        });
        assert_eq!(
            build_hosted_request_body(&empty_model).unwrap_err().code,
            CloudErrorCode::InvalidRequest
        );
    }

    /// 注入后预算复核（D5.1-AIP-r1-r1）：原始 body 恰好贴着路由上限时，
    /// `customProvider` 注入会把最终 HTTP body 推过线——必须在出站前拒绝。
    #[test]
    fn hosted_body_budget_rechecked_after_system_config_injection() {
        // 贴近 256 KiB 上限的合法 body（注入前仍在预算内）。
        let mut near_limit = hosted_request();
        let pad = "x".repeat(HOSTED_BODY_DEFAULT_MAX_BYTES - 4096);
        near_limit.body = serde_json::json!({"answers": [], "pad": pad});
        assert!(build_hosted_request_body(&near_limit).is_ok());
        // 同一份 body + systemConfig → 注入后超过 256 KiB → 拒绝。
        near_limit.system_config = Some(CloudHostedSystemConfig {
            model_id: Some("glm-5.3-flash".to_string()),
            generation_overrides: Some(serde_json::json!({
                "temperature": 0.7,
                "maxOutputTokens": 2048,
                "thinking": {"mode": "enabled", "effort": "high"},
            })),
        });
        // 注入量很小不足以超限：先确认正常注入路径仍通过。
        assert!(build_hosted_request_body(&near_limit).is_ok());

        // 真正贴边：让注入后的增量越过上限。
        let mut edge = hosted_request();
        let prefix_overhead = serde_json::to_vec(&serde_json::json!({"answers": [], "pad": ""}))
            .unwrap()
            .len();
        let injection_overhead = serde_json::to_vec(&serde_json::json!({
            "customProvider": {
                "providerId": "system",
                "modelId": "glm-5.3-flash",
                "apiKey": "",
            }
        }))
        .unwrap()
        .len()
            - 2; // 合入现有对象时去掉外层花括号开销
        let pad =
            "x".repeat(HOSTED_BODY_DEFAULT_MAX_BYTES - prefix_overhead - injection_overhead + 8);
        edge.body = serde_json::json!({"answers": [], "pad": pad});
        // 注入前恰好在上限之内；注入 customProvider 后必然越线。
        let pre_size = serde_json::to_vec(&edge.body).unwrap().len();
        assert!(pre_size <= HOSTED_BODY_DEFAULT_MAX_BYTES);
        edge.system_config = Some(CloudHostedSystemConfig {
            model_id: Some("glm-5.3-flash".to_string()),
            generation_overrides: None,
        });
        assert_eq!(
            build_hosted_request_body(&edge).unwrap_err().code,
            CloudErrorCode::InvalidRequest
        );
    }

    #[test]
    fn hosted_duplicate_is_rejected_while_compatibility_probe_is_pending() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();
            let first_sink = VecSink::new();
            let second_sink = VecSink::new();
            let (first, second) = tokio::join!(
                biased;
                stream_hosted_ai(&state, &secrets, &registry, hosted_request(), &first_sink),
                stream_hosted_ai(&state, &secrets, &registry, hosted_request(), &second_sink),
            );
            assert!(first.is_ok());
            assert_eq!(second.unwrap_err().code, CloudErrorCode::InvalidRequest);
            assert!(second_sink.events.lock().unwrap().is_empty());
        });
    }

    #[test]
    fn hosted_byok_all_families_use_fixed_routes_and_native_secret() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            secrets.set(&crate::provider_target::preset_secret_ref("deepseek").unwrap(), "fake-only-key").unwrap();
            let registry = crate::ai::RequestRegistry::default();
            // Tavern v1 的额外握手在专用测试覆盖；其余路由保留原通用协议回归。
            for (route, is_stream) in HOSTED_STREAM_ROUTES.iter().filter(|route| **route != HOSTED_ROUTE_TAVERN_STREAM).map(|route| (*route, true))
                .chain(HOSTED_JSON_ROUTES.iter().map(|route| (*route, false))) {
                    let mut request = hosted_request();
                    request.route_id = route.into();
                    request.preset_config = Some(CloudHostedPresetConfig {
                        provider_id: "deepseek".into(), model_id: "custom-model".into(), generation_overrides: None,
                    });
                    if route == HOSTED_ROUTE_NAME {
                        request.body = serde_json::json!({"name":"小满"});
                        let reads = secrets.resolves.load(Ordering::SeqCst);
                        let previous = server.last_generate_body.lock().unwrap().clone();
                        assert_eq!(hosted_ai_request(&state, &secrets, &registry, request).await.unwrap_err().code, CloudErrorCode::InvalidRequest);
                        assert_eq!(secrets.resolves.load(Ordering::SeqCst), reads);
                        assert_eq!(*server.last_generate_body.lock().unwrap(), previous);
                        continue;
                    }
                    if route == HOSTED_ROUTE_RPG {
                        request.request_id = uuid::Uuid::new_v4().to_string();
                        request.body = serde_json::json!({"requestId":request.request_id, "source":{"name":"雪","text":"冰盾"}});
                    }
                    if route == HOSTED_ROUTE_TAVERN {
                        request.body = serde_json::json!({"template":"general","language":"zh-CN","sourceName":"","attachments":[]});
                    }
                    if is_stream {
                        let sink = VecSink::new();
                        stream_hosted_ai(&state, &secrets, &registry, request, &sink).await.unwrap();
                        assert!(!serde_json::to_string(&*sink.events.lock().unwrap()).unwrap().contains("fake-only-key"));
                    } else {
                        let response = hosted_ai_request(&state, &secrets, &registry, request).await.unwrap();
                        assert_eq!(response.status, 200);
                        assert!(!response.body.to_string().contains("fake-only-key"));
                    }
                    let sent = server.last_generate_body.lock().unwrap().clone().unwrap();
                    assert_eq!(sent["customProvider"], serde_json::json!({
                        "providerId": "deepseek", "modelId": "custom-model", "apiKey": "fake-only-key"
                    }));
                    assert!(!server.last_generate_headers.lock().unwrap().as_ref().unwrap().contains("fake-only-key"));
            }
        });
    }

    #[test]
    fn hosted_byok_http_failure_drops_echoed_credentials() {
        rt().block_on(async {
            let server = spawn_mock_server();
            *server.hosted_json_response.lock().unwrap() = Some((
                401,
                r#"{"error":"fake-only-key","details":{"key":"fake-only-key"}}"#.into(),
            ));
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            secrets
                .set(
                    &crate::provider_target::preset_secret_ref("deepseek").unwrap(),
                    "fake-only-key",
                )
                .unwrap();
            let registry = crate::ai::RequestRegistry::default();
            let mut request = hosted_request();
            request.route_id = HOSTED_ROUTE_DETAILS.into();
            request.preset_config = Some(CloudHostedPresetConfig {
                provider_id: "deepseek".into(),
                model_id: "custom".into(),
                generation_overrides: None,
            });
            let response = hosted_ai_request(&state, &secrets, &registry, request)
                .await
                .unwrap();
            assert_eq!(response.status, 401);
            assert!(!response.body.to_string().contains("fake-only-key"));
        });
    }

    #[test]
    fn hosted_preset_injects_snapshot_without_profile_or_renderer_secret() {
        let secrets = MemorySecrets::new();
        let secret_ref = crate::provider_target::preset_secret_ref("deepseek").unwrap();
        secrets.set(&secret_ref, "fake-before").unwrap();
        let mut request = hosted_request();
        request.preset_config = Some(CloudHostedPresetConfig {
            provider_id: "deepseek".into(),
            model_id: "\u{feff} custom-model \u{feff}".into(),
            generation_overrides: Some(serde_json::json!({"temperature": 0.4})),
        });
        let mut body = build_hosted_request_body(&request).unwrap();
        inject_hosted_preset(&mut body, request.preset_config.as_ref(), &secrets).unwrap();
        secrets.set(&secret_ref, "fake-after").unwrap();
        assert_eq!(body["customProvider"]["apiKey"], "fake-before");
        assert_eq!(body["customProvider"]["modelId"], "custom-model");
        assert_eq!(body["customProvider"]["providerId"], "deepseek");
        assert!(body["customProvider"].get("baseUrl").is_none());
        secrets.delete(&secret_ref).unwrap();
        assert!(inject_hosted_preset(&mut body, request.preset_config.as_ref(), &secrets).is_err());
        request.system_config = Some(CloudHostedSystemConfig {
            model_id: None,
            generation_overrides: None,
        });
        assert!(build_hosted_request_body(&request).is_err());
    }

    #[test]
    fn hosted_preset_sends_shared_canonical_model_alias() {
        let secrets = MemorySecrets::new();
        secrets
            .set(
                &crate::provider_target::preset_secret_ref("deepseek").unwrap(),
                "fake-key",
            )
            .unwrap();
        let config = CloudHostedPresetConfig {
            provider_id: "deepseek".into(),
            model_id: "\u{feff} DEEPSEEK-V4-FLASH-0731 ".into(),
            generation_overrides: None,
        };
        let mut body = serde_json::json!({});
        inject_hosted_preset(&mut body, Some(&config), &secrets).unwrap();
        assert_eq!(body["customProvider"]["modelId"], "deepseek-v4-flash");
    }

    #[test]
    fn hosted_parameter_error_never_echoes_unknown_field_name() {
        let error = normalize_hosted_generation_overrides(&serde_json::json!({
            "fake-credential-in-field-name": "fake-secret-value"
        }))
        .unwrap_err();
        assert_eq!(error.code, CloudErrorCode::InvalidRequest);
        assert!(!error.message.contains("fake-"));
    }

    #[test]
    fn hosted_preset_rejects_null_and_rechecks_final_body_budget() {
        for preset in [
            serde_json::Value::Null,
            serde_json::json!({
                "providerId": "deepseek", "modelId": "custom", "generationOverrides": null
            }),
        ] {
            assert!(
                serde_json::from_value::<CloudHostedGenerateRequest>(serde_json::json!({
                    "requestId": "req-null", "routeId": HOSTED_ROUTE_DETAILS_STREAM,
                    "body": {}, "presetConfig": preset,
                }))
                .is_err()
            );
        }
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            secrets
                .set(
                    &crate::provider_target::preset_secret_ref("deepseek").unwrap(),
                    &"k".repeat(1024),
                )
                .unwrap();
            let mut request = hosted_request();
            request.body =
                serde_json::json!({"pad": "x".repeat(HOSTED_BODY_DEFAULT_MAX_BYTES - 100)});
            request.preset_config = Some(CloudHostedPresetConfig {
                provider_id: "deepseek".into(),
                model_id: "custom".into(),
                generation_overrides: None,
            });
            assert!(build_hosted_request_body(&request).is_ok());
            let registry = crate::ai::RequestRegistry::default();
            let sink = VecSink::new();
            let error = stream_hosted_ai(&state, &secrets, &registry, request, &sink)
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);
            assert!(server.last_generate_body.lock().unwrap().is_none());
        });
    }

    #[test]
    fn hosted_preset_rejects_unknown_provider_models_and_parameters() {
        let secrets = MemorySecrets::new();
        for (provider_id, model_id) in [
            ("system", "default"),
            ("missing", "m"),
            ("deepseek", ""),
            ("deepseek", "a\nb"),
            ("deepseek", "a\u{85}b"),
            ("deepseek", "a\u{9f}b"),
        ] {
            let config = CloudHostedPresetConfig {
                provider_id: provider_id.into(),
                model_id: model_id.into(),
                generation_overrides: None,
            };
            assert!(
                inject_hosted_preset(&mut serde_json::json!({}), Some(&config), &secrets).is_err()
            );
        }
        for invalid in [
            serde_json::json!({"baseUrl": "https://evil.invalid"}),
            serde_json::json!({"maxOutputTokens": 0}),
            serde_json::json!({"thinking": {"mode": "disabled", "effort": "high"}}),
        ] {
            assert!(normalize_hosted_generation_overrides(&invalid).is_err());
        }
        assert!(normalize_hosted_generation_overrides(
            &serde_json::json!({"thinking": {"mode": "enabled", "effort": "high"}})
        )
        .is_ok());
    }

    #[test]
    fn hosted_byok_error_never_forwards_provider_diagnostics() {
        let event = HostedSseEvent {
            event: "error".into(),
            data: serde_json::json!({
                "error": "fake-secret", "details": {"authorization": "fake-secret"}, "future": "fake-secret", "retryAfterSeconds": 20
            }),
        };
        let result = sanitize_hosted_error(event, true);
        assert!(!result.data.to_string().contains("fake-secret"));
        assert_eq!(result.data["retryAfterSeconds"], 20);
        assert_eq!(
            sanitize_hosted_error(hosted_error_event("已取消", "cancelled"), false).data["code"],
            "cancelled"
        );
    }

    #[test]
    fn hosted_sse_parser_filters_and_joins() {
        let mut parser = HostedSseParser::new();
        let mut events = Vec::new();
        // 分片到达 + 未知事件名 + 非 JSON data 都不得中断流。
        parser
            .push("event: markdown\ndata: {\"chunk\":\"一", &mut events)
            .unwrap();
        parser
            .push(
                "段\"}\n\nevent: unknown_future\ndata: {}\n\nevent: markdown\ndata: not-json\n\n",
                &mut events,
            )
            .unwrap();
        parser
            .push("event: done\ndata: {\"ok\":true}\n\n", &mut events)
            .unwrap();
        parser.finish(&mut events).unwrap();
        let names: Vec<&str> = events.iter().map(|e| e.event.as_str()).collect();
        assert_eq!(names, ["markdown", "done"]);
        assert_eq!(events[0].data["chunk"], "一段");
    }

    /// 标准 SSE 的 CRLF 帧边界与行尾同样必须被消费。
    #[test]
    fn hosted_sse_parser_accepts_crlf() {
        let mut parser = HostedSseParser::new();
        let mut events = Vec::new();
        parser
            .push(
                "event: markdown\r\ndata: {\"chunk\":\"一\"}\r\n\r\n",
                &mut events,
            )
            .unwrap();
        parser
            .push("event: done\r\ndata: {\"ok\":true}\r\n\r\n", &mut events)
            .unwrap();
        let names: Vec<&str> = events.iter().map(|e| e.event.as_str()).collect();
        assert_eq!(names, ["markdown", "done"]);
        assert_eq!(events[0].data["chunk"], "一");
    }

    /// 缓冲与单帧上限：不发送帧边界的流不得无限占用内存。
    #[test]
    fn hosted_sse_parser_bounds_buffer_and_frame() {
        let mut parser = HostedSseParser::new();
        let mut events = Vec::new();
        // 无帧边界的超大分片 → 缓冲超限。
        let flood = "x".repeat(HOSTED_SSE_MAX_BUFFER_BYTES + 1);
        let error = parser.push(&flood, &mut events).unwrap_err();
        assert_eq!(error.code, CloudErrorCode::InvalidResponse);

        // 有边界但单帧超限 → 同样拒绝。
        let mut parser = HostedSseParser::new();
        let frame = format!(
            "event: markdown\ndata: \"{}\"\n\n",
            "y".repeat(HOSTED_SSE_MAX_FRAME_BYTES)
        );
        let error = parser.push(&frame, &mut events).unwrap_err();
        assert_eq!(error.code, CloudErrorCode::InvalidResponse);
    }

    #[test]
    #[ignore = "由 Web 通行密钥浏览器验收启动，需要隔离的本地 Web 服务"]
    fn passkey_browser_desktop_return() {
        use std::io::Write;

        let origin =
            std::env::var("MAHOSHOJO_PASSKEY_TEST_ORIGIN").expect("missing local test origin");
        let url = url::Url::parse(&origin).expect("invalid test origin");
        assert_eq!(url.scheme(), "http");
        assert_eq!(url.host_str(), Some("localhost"));
        assert!(url.port().is_some());
        assert_eq!(url.origin().ascii_serialization(), origin);
        let work = std::env::var_os("MAHOSHOJO_PASSKEY_TEST_DIR").expect("missing test directory");
        let work = std::path::PathBuf::from(work);
        assert!(work.is_absolute() && work.is_dir());

        tauri::async_runtime::block_on(async {
            let state = CloudState::with_origin(&origin);
            let secrets = MemorySecrets::new();
            let begin = cloud_login_begin(&state)
                .await
                .expect("could not start the native flow");
            let mut handoff = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(work.join("desktop-authorize-url"))
                .expect("could not create the browser handoff");
            writeln!(handoff, "{}", begin.authorize_url)
                .expect("could not write the browser handoff");
            drop(handoff);

            let outcome = tokio::time::timeout(
                Duration::from_secs(90),
                cloud_login_await(&state, &begin.flow_id, &secrets),
            )
            .await
            .expect("browser did not return to the loopback listener")
            .expect("could not await the native flow");
            let CloudLoginOutcome::SignedIn { account, .. } = outcome else {
                panic!("native grant exchange failed: {outcome:?}");
            };
            assert_eq!(account.username, "passkey-fixture");
            let status = cloud_auth_status(&state, &secrets)
                .await
                .expect("could not check the native session");
            assert!(
                matches!(status, CloudSessionStatus::Active { account: active, .. }
                if active.user_id == account.user_id && active.username == account.username)
            );
        });
    }

    #[test]
    fn hosted_stream_end_to_end() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();
            let sink = VecSink::new();

            // 已登录会话：cookie 应随生成请求一起发出。
            store_session(
                &secrets,
                &StoredSession {
                    cookie: "better-auth.session_token=native.tok".to_string(),
                    activity_token: None,
                    auth_key: None,
                    session_expires_at: None,
                    account: CloudAccountRecord {
                        user_id: 7,
                        username: "homura".to_string(),
                        display_name: None,
                    },
                },
            )
            .unwrap();

            stream_hosted_ai(&state, &secrets, &registry, hosted_request(), &sink)
                .await
                .expect("stream must complete");

            // 服务端视角：系统通道不带 customProvider，账号 cookie 在 header。
            let sent = server.last_generate_body.lock().unwrap().clone().unwrap();
            assert!(!sent.as_object().unwrap().contains_key("customProvider"));
            let headers = server
                .last_generate_headers
                .lock()
                .unwrap()
                .clone()
                .unwrap();
            assert!(headers
                .to_lowercase()
                .contains("cookie: better-auth.session_token=native.tok"));
            assert!(headers.to_lowercase().contains("accept: text/event-stream"));

            // renderer 视角：五个事件原样转发、done 为终态。
            let events = sink.events.lock().unwrap();
            let names: Vec<&str> = events.iter().map(|e| e.event.as_str()).collect();
            assert_eq!(
                names,
                [
                    "reasoning",
                    "reasoning_done",
                    "markdown",
                    "telemetry",
                    "done"
                ]
            );
            assert_eq!(events.last().unwrap().data["ok"], true);
        });
    }

    /// 升华是扁平原卡请求；独立核对真实路径、SSE协商和业务正文无损透传。
    #[test]
    fn hosted_sublimation_fixed_routes_preserve_full_body_and_response() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            store_session(
                &secrets,
                &StoredSession {
                    cookie: "better-auth.session_token=sublimation-test".to_string(),
                    activity_token: None,
                    auth_key: None,
                    session_expires_at: None,
                    account: CloudAccountRecord {
                        user_id: 7,
                        username: "homura".into(),
                        display_name: None,
                    },
                },
            )
            .unwrap();
            let registry = crate::ai::RequestRegistry::default();
            // 完整卡可以超过默认256KiB；native不应用stream服务器的8000字符截断。
            let original = serde_json::json!({
                "name": "保留角色", "content": "角".repeat(100_000),
                "narrativeHistory": "完整引用".repeat(3_000),
                "arena_history": {"entries": [{"id": 1, "text": "原历战"}]},
                "current_state": {"status": "原状态"},
                "readArenaHistory": true, "writeArenaHistory": false,
                "readCurrentState": false, "writeCurrentState": true,
                "arenaHistoryRetentionStrategy": "keep-all",
                "fieldsToPreserve": ["name"], "questionnaires": []
            });
            for (route_id, expected_target, is_stream) in [
                (
                    HOSTED_ROUTE_SUBLIMATION_STREAM,
                    "/api/generate-sublimation-stream?format=sse",
                    true,
                ),
                (HOSTED_ROUTE_SUBLIMATION, "/api/generate-sublimation", false),
            ] {
                let mut request = hosted_request();
                request.route_id = route_id.into();
                request.body = original.clone();
                if is_stream {
                    let sink = VecSink::new();
                    stream_hosted_ai(&state, &secrets, &registry, request, &sink)
                        .await
                        .unwrap();
                    let events = sink.events.lock().unwrap();
                    assert_eq!(
                        events
                            .iter()
                            .map(|event| event.event.as_str())
                            .collect::<Vec<_>>(),
                        [
                            "reasoning",
                            "reasoning_done",
                            "markdown",
                            "telemetry",
                            "done"
                        ]
                    );
                    assert_eq!(events[2].data["chunk"], "一段正文");
                } else {
                    let response = hosted_ai_request(&state, &secrets, &registry, request)
                        .await
                        .unwrap();
                    assert_eq!(response.status, 200);
                    assert_eq!(response.body["data"]["signature"], "sig.v1");
                    assert_eq!(response.body["aiMeta"]["aiModel"], "glm-5.3-flash");
                }
                assert_eq!(
                    server.last_generate_body.lock().unwrap().as_ref(),
                    Some(&original)
                );
                let headers = server
                    .last_generate_headers
                    .lock()
                    .unwrap()
                    .clone()
                    .unwrap();
                assert_eq!(
                    headers.lines().next().unwrap(),
                    format!("POST {expected_target} HTTP/1.1")
                );
                assert!(headers
                    .to_ascii_lowercase()
                    .contains("cookie: better-auth.session_token=sublimation-test"));
                assert!(headers.to_ascii_lowercase().contains(if is_stream {
                    "accept: text/event-stream"
                } else {
                    "x-mahoshojo-ai-meta: 1"
                }));
                assert_eq!(registry.len(), 0);
            }
        });
    }

    #[test]
    fn hosted_sublimation_rejects_crossed_routes_and_renderer_injection_before_dispatch() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();
            for is_stream in [true, false] {
                for body in [
                    serde_json::json!(null),
                    serde_json::json!([]),
                    serde_json::json!({"name": "卡", "customProvider": {"apiKey": "renderer-key"}}),
                ] {
                    let mut request = hosted_request();
                    request.route_id = if is_stream {
                        HOSTED_ROUTE_SUBLIMATION_STREAM
                    } else {
                        HOSTED_ROUTE_SUBLIMATION
                    }
                    .into();
                    request.body = body;
                    let error = if is_stream {
                        stream_hosted_ai(&state, &secrets, &registry, request, &VecSink::new())
                            .await
                            .unwrap_err()
                    } else {
                        hosted_ai_request(&state, &secrets, &registry, request)
                            .await
                            .unwrap_err()
                    };
                    assert_eq!(error.code, CloudErrorCode::InvalidRequest);
                }
                for invalid_route in [
                    if is_stream {
                        HOSTED_ROUTE_SUBLIMATION
                    } else {
                        HOSTED_ROUTE_SUBLIMATION_STREAM
                    },
                    "/api/generate-sublimation",
                    "generate-sublimation-stream?format=sse",
                ] {
                    let mut request = hosted_request();
                    request.route_id = invalid_route.into();
                    let error = if is_stream {
                        stream_hosted_ai(&state, &secrets, &registry, request, &VecSink::new())
                            .await
                            .unwrap_err()
                    } else {
                        hosted_ai_request(&state, &secrets, &registry, request)
                            .await
                            .unwrap_err()
                    };
                    assert_eq!(error.code, CloudErrorCode::InvalidRequest);
                }
            }
            assert!(server.last_generate_body.lock().unwrap().is_none());
            assert_eq!(registry.len(), 0);
        });
    }

    #[test]
    fn hosted_sublimation_utf8_budget_is_exact_and_rechecked_after_native_injection() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();
            secrets
                .set(
                    &crate::provider_target::preset_secret_ref("deepseek").unwrap(),
                    "test-native-secret",
                )
                .unwrap();
            for route_id in [HOSTED_ROUTE_SUBLIMATION, HOSTED_ROUTE_SUBLIMATION_STREAM] {
                let mut request = hosted_request();
                request.route_id = route_id.into();
                let empty = serde_json::json!({"name": "完整卡", "narrativeHistory": ""});
                let text_bytes =
                    HOSTED_BODY_SUBLIMATION_MAX_BYTES - serde_json::to_vec(&empty).unwrap().len();
                let history = "角🌟".repeat(text_bytes / 7) + &"x".repeat(text_bytes % 7);
                request.body = serde_json::json!({"name": "完整卡", "narrativeHistory": history});
                assert_eq!(
                    serde_json::to_vec(&request.body).unwrap().len(),
                    HOSTED_BODY_SUBLIMATION_MAX_BYTES
                );
                assert_eq!(build_hosted_request_body(&request).unwrap(), request.body);
                request.body["narrativeHistory"] = serde_json::json!(
                    request.body["narrativeHistory"]
                        .as_str()
                        .unwrap()
                        .to_string()
                        + "x"
                );
                let error = build_hosted_request_body(&request).unwrap_err();
                assert_eq!(error.code, CloudErrorCode::InvalidRequest);
                assert!(error.message.contains("4 MiB"));
                let mut restored = request.body["narrativeHistory"]
                    .as_str()
                    .unwrap()
                    .to_string();
                restored.pop();
                request.body["narrativeHistory"] = serde_json::json!(restored);
                request.system_config = Some(CloudHostedSystemConfig {
                    model_id: Some("glm-5.3-flash".into()),
                    generation_overrides: None,
                });
                assert_eq!(
                    build_hosted_request_body(&request).unwrap_err().code,
                    CloudErrorCode::InvalidRequest
                );
                request.system_config = None;
                request.preset_config = Some(CloudHostedPresetConfig {
                    provider_id: "deepseek".into(),
                    model_id: "custom-model".into(),
                    generation_overrides: None,
                });
                let error = prepare_hosted_dispatch(
                    &state,
                    &secrets,
                    &request,
                    if route_id == HOSTED_ROUTE_SUBLIMATION {
                        HOSTED_JSON_ROUTES
                    } else {
                        HOSTED_STREAM_ROUTES
                    },
                )
                .await
                .unwrap_err();
                assert_eq!(error.code, CloudErrorCode::InvalidRequest);
                assert!(error.message.contains("4 MiB"));
                assert!(!error.message.contains("test-native-secret"));
            }
            assert!(server.last_generate_body.lock().unwrap().is_none());
            assert_eq!(registry.len(), 0);
        });
    }

    /// 首个终态到达后立即停止：done 之后的上游帧不再转发。
    #[test]
    fn hosted_stream_stops_after_terminal() {
        rt().block_on(async {
            let server = spawn_mock_server();
            *server.hosted_sse_body.lock().unwrap() = Some(
                concat!(
                    "event: done\ndata: {\"ok\":true}\n\n",
                    "event: markdown\ndata: {\"chunk\":\"迟到\"}\n\n",
                )
                .to_string(),
            );
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();
            let sink = VecSink::new();

            stream_hosted_ai(&state, &secrets, &registry, hosted_request(), &sink)
                .await
                .unwrap();
            let events = sink.events.lock().unwrap();
            let names: Vec<&str> = events.iter().map(|e| e.event.as_str()).collect();
            assert_eq!(names, ["done"]);
        });
    }

    /// EOF 前未收到 done/error 是上游协议异常：合成 invalid-response error，
    /// 不合成假 done 冒充成功。
    #[test]
    fn hosted_stream_eof_without_terminal_is_diagnosed() {
        rt().block_on(async {
            let server = spawn_mock_server();
            *server.hosted_sse_body.lock().unwrap() =
                Some("event: markdown\ndata: {\"chunk\":\"半段\"}\n\n".to_string());
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();
            let sink = VecSink::new();

            stream_hosted_ai(&state, &secrets, &registry, hosted_request(), &sink)
                .await
                .unwrap();
            let events = sink.events.lock().unwrap();
            let names: Vec<&str> = events.iter().map(|e| e.event.as_str()).collect();
            assert_eq!(names, ["markdown", "error"]);
            assert_eq!(events.last().unwrap().data["code"], "invalid-response");
        });
    }

    #[test]
    fn hosted_stream_anonymous_and_system_channel() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();
            let sink = VecSink::new();

            // 未登录 + 系统默认通道：不带 cookie、不带 customProvider。
            stream_hosted_ai(&state, &secrets, &registry, hosted_request(), &sink)
                .await
                .unwrap();
            let sent = server.last_generate_body.lock().unwrap().clone().unwrap();
            assert!(!sent.as_object().unwrap().contains_key("customProvider"));
            let headers = server
                .last_generate_headers
                .lock()
                .unwrap()
                .clone()
                .unwrap();
            assert!(!headers.to_lowercase().contains("cookie:"));
        });
    }

    /// 「使用系统默认配置」通道的显式模型选择经完整 dispatch 到达 wire
    /// （D5.1-AIP-r1）：native 注入 `customProvider:{providerId:'system'}`，
    /// 服务端按 Web 同形载荷裁决——凭据字段依旧不越过边界。
    #[test]
    fn hosted_stream_system_config_reaches_the_wire() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();
            let sink = VecSink::new();

            let mut request = hosted_request();
            request.system_config = Some(CloudHostedSystemConfig {
                model_id: Some("glm-5.3-flash".to_string()),
                generation_overrides: Some(serde_json::json!({"temperature": 0.5})),
            });
            stream_hosted_ai(&state, &secrets, &registry, request, &sink)
                .await
                .unwrap();
            let sent = server.last_generate_body.lock().unwrap().clone().unwrap();
            let custom_provider = &sent["customProvider"];
            assert_eq!(custom_provider["providerId"], "system");
            assert_eq!(custom_provider["modelId"], "glm-5.3-flash");
            assert_eq!(custom_provider["apiKey"], "");
            assert_eq!(custom_provider["generationOverrides"]["temperature"], 0.5);
        });
    }

    #[test]
    fn hosted_stream_rejects_unknown_route_and_duplicate_inflight_request_id() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();
            let sink = VecSink::new();

            let mut bad_route = hosted_request();
            bad_route.route_id = "arbitrary-internal-route".to_string();
            let error = stream_hosted_ai(&state, &secrets, &registry, bad_route, &sink)
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);

            // 同一 requestId 并发 → 第二次被拒绝。
            let first = hosted_request();
            let mut second = hosted_request();
            second.request_id = "req-1".to_string();
            registry.register("req-1").unwrap();
            let error = stream_hosted_ai(&state, &secrets, &registry, second, &sink)
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);
            registry.finish("req-1");
            // 干净后可以再次使用。
            stream_hosted_ai(&state, &secrets, &registry, first, &sink)
                .await
                .unwrap();
        });
    }

    /// DESK-094：hosted dispatch 前必须过契约兼容门禁。不可达 / 已声明不兼容 /
    /// 未声明版本都 fail-closed，生成请求不得发出；门禁失败不得占用 requestId。
    #[test]
    fn hosted_stream_requires_compatible_contract_before_dispatch() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();
            let sink = VecSink::new();

            // 已声明但不兼容的版本 → protocol-mismatch，生成请求未发出。
            *server.readiness_override.lock().unwrap() = Some((
                200,
                serde_json::json!({"ok": true, "contractVersion": "g99e9-v9"}).to_string(),
            ));
            let error = stream_hosted_ai(&state, &secrets, &registry, hosted_request(), &sink)
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::ProtocolMismatch);
            assert!(
                server.last_generate_body.lock().unwrap().is_none(),
                "incompatible contract must stop before dispatch"
            );

            // 可达但未声明 contractVersion → 同样 fail-closed，不能当兼容放行。
            *server.readiness_override.lock().unwrap() =
                Some((200, serde_json::json!({"ok": true}).to_string()));
            let error = stream_hosted_ai(&state, &secrets, &registry, hosted_request(), &sink)
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::ProtocolMismatch);
            assert!(server.last_generate_body.lock().unwrap().is_none());
            // UI 投影同样如实表达「无法确认」而不是「兼容」。
            let online = cloud_online_status(&state, &secrets).await;
            assert!(online.reachable);
            assert_eq!(online.contract_version, None);
            assert_eq!(online.compatible, None);

            // readiness 非 2xx → 不可达。
            *server.readiness_override.lock().unwrap() = Some((503, "{}".to_string()));
            let error = stream_hosted_ai(&state, &secrets, &registry, hosted_request(), &sink)
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::ServerUnavailable);
            assert!(server.last_generate_body.lock().unwrap().is_none());

            // 服务完全不可达（已关闭端口）→ 同样 server-unavailable。
            let dead = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let dead_origin = format!("http://127.0.0.1:{}", dead.local_addr().unwrap().port());
            drop(dead);
            let dead_state = CloudState::with_origin(&dead_origin);
            let error = stream_hosted_ai(&dead_state, &secrets, &registry, hosted_request(), &sink)
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::ServerUnavailable);
            assert!(sink.events.lock().unwrap().is_empty());

            // 门禁失败不产生 requestId 残留：同名请求可重新发起。
            *server.readiness_override.lock().unwrap() = None;
            stream_hosted_ai(&state, &secrets, &registry, hosted_request(), &sink)
                .await
                .expect("compatible probe must let the request through");
        });
    }

    mod tavern_stream_tests {
        use super::*;
        include!("cloud_tavern_stream_tests.rs");
    }

    mod tavern_conversion {
        use super::*;
        include!("cloud_tavern_tests.rs");
    }

    mod rpg_generation {
        use super::*;
        include!("cloud_rpg_tests.rs");
    }

    mod name_generation {
        use super::*;
        include!("cloud_name_tests.rs");
    }

    /* ── hosted 非流式 JSON 生成（D5.1a） ────────────────────────────── */

    fn hosted_json_request() -> CloudHostedGenerateRequest {
        CloudHostedGenerateRequest {
            request_id: "req-json-1".to_string(),
            route_id: HOSTED_ROUTE_DETAILS.to_string(),
            body: serde_json::json!({
                "answers": [{"questionId": "q1", "answer": "a"}],
                "allowNativeSignature": true,
            }),
            system_config: None,
            preset_config: None,
        }
    }

    #[test]
    fn hosted_json_end_to_end() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();
            store_session(
                &secrets,
                &StoredSession {
                    cookie: "better-auth.session_token=native.tok".to_string(),
                    activity_token: None,
                    auth_key: None,
                    session_expires_at: None,
                    account: CloudAccountRecord {
                        user_id: 7,
                        username: "homura".to_string(),
                        display_name: None,
                    },
                },
            )
            .unwrap();

            let response = hosted_ai_request(&state, &secrets, &registry, hosted_json_request())
                .await
                .expect("request must complete");
            assert_eq!(response.status, 200);
            // `{data, aiMeta}` 包装原样透传——签名结果与推理元数据都在 body 里。
            assert_eq!(response.body["data"]["codename"], "homura");
            assert_eq!(response.body["data"]["signature"], "sig.v1");
            assert_eq!(response.body["aiMeta"]["aiModel"], "glm-5.3-flash");

            // 服务端视角：aiMeta 请求头、会话 cookie、无 customProvider、
            // allowNativeSignature 业务字段原样上行。
            let headers = server
                .last_generate_headers
                .lock()
                .unwrap()
                .clone()
                .unwrap()
                .to_lowercase();
            assert!(headers.contains("x-mahoshojo-ai-meta: 1"));
            assert!(headers.contains("cookie: better-auth.session_token=native.tok"));
            let sent = server.last_generate_body.lock().unwrap().clone().unwrap();
            assert!(!sent.as_object().unwrap().contains_key("customProvider"));
            assert_eq!(sent["allowNativeSignature"], true);
        });
    }

    #[test]
    fn hosted_json_rejects_unknown_route_and_duplicate_inflight() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();

            // 流式路由不属于非流式白名单——两侧枚举独立钉死。
            let mut bad_route = hosted_json_request();
            bad_route.route_id = HOSTED_ROUTE_DETAILS_STREAM.to_string();
            let error = hosted_ai_request(&state, &secrets, &registry, bad_route)
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);
            assert!(server.last_generate_body.lock().unwrap().is_none());

            registry.register("req-json-1").unwrap();
            let error = hosted_ai_request(&state, &secrets, &registry, hosted_json_request())
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);
            registry.finish("req-json-1");
        });
    }

    /// DESK-094 对非流式通路同样强制：契约不兼容在 dispatch 前 fail-closed。
    #[test]
    fn hosted_json_requires_compatible_contract_before_dispatch() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();

            *server.readiness_override.lock().unwrap() = Some((
                200,
                serde_json::json!({"ok": true, "contractVersion": "g99e9-v9"}).to_string(),
            ));
            let error = hosted_ai_request(&state, &secrets, &registry, hosted_json_request())
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::ProtocolMismatch);
            assert!(
                server.last_generate_body.lock().unwrap().is_none(),
                "incompatible contract must stop before dispatch"
            );
        });
    }

    /// 非 2xx 不做业务解读：JSON 错误体原样透传，非 JSON 错误页（网关 HTML）
    /// 投影为 null 正文——HTTP status 本身就是诊断信号。
    #[test]
    fn hosted_json_error_status_passthrough() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();

            *server.hosted_json_response.lock().unwrap() = Some((
                429,
                serde_json::json!({"error": "rate limited", "retryAfterSeconds": 60}).to_string(),
            ));
            let response = hosted_ai_request(&state, &secrets, &registry, hosted_json_request())
                .await
                .expect("non-2xx is a business projection, not a transport failure");
            assert_eq!(response.status, 429);
            assert_eq!(response.body["retryAfterSeconds"], 60);

            *server.hosted_json_response.lock().unwrap() =
                Some((524, "<html><body>Origin Time-out</body></html>".to_string()));
            let response = hosted_ai_request(&state, &secrets, &registry, hosted_json_request())
                .await
                .unwrap();
            assert_eq!(response.status, 524);
            assert!(response.body.is_null());
        });
    }

    /// 2xx 必须是 JSON——成功状态却读不出正文是协议异常，不能投影为成功。
    #[test]
    fn hosted_json_success_requires_json_body() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let registry = crate::ai::RequestRegistry::default();

            *server.hosted_json_response.lock().unwrap() = Some((200, "not-json".to_string()));
            let error = hosted_ai_request(&state, &secrets, &registry, hosted_json_request())
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidResponse);
        });
    }

    /// 真实 socket：先完整响应 readiness，再立即发生成响应头和半截 body，等待客户端断连。
    async fn delayed_hosted_body_server(
        status: u16,
        route: &'static str,
    ) -> (String, oneshot::Receiver<()>, tokio::task::JoinHandle<bool>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let (headers_sent, headers_seen) = oneshot::channel();
        let server = tokio::spawn(async move {
            for index in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffer = Vec::new();
                let mut chunk = [0u8; 4096];
                let head_end = loop {
                    let count = stream.read(&mut chunk).await.unwrap();
                    assert!(count > 0);
                    buffer.extend_from_slice(&chunk[..count]);
                    if let Some(end) = find_subslice(&buffer, b"\r\n\r\n") {
                        break end + 4;
                    }
                };
                let head = String::from_utf8_lossy(&buffer[..head_end]);
                let content_length = head
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .and_then(|value| value.trim().parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                let expected_path = if index == 0 { DR_READINESS_PATH } else { route };
                assert!(head.lines().next().unwrap().contains(expected_path));
                while buffer.len() < head_end + content_length {
                    let count = stream.read(&mut chunk).await.unwrap();
                    assert!(count > 0);
                    buffer.extend_from_slice(&chunk[..count]);
                }
                if index == 0 {
                    let body =
                        serde_json::json!({"ok": true, "contractVersion": HOSTED_CONTRACT_VERSION})
                            .to_string();
                    stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
                    stream.shutdown().await.unwrap();
                } else {
                    let (content_type, partial) = if status == 200 && route.ends_with("-stream") {
                        (
                            "text/event-stream",
                            "event: markdown\ndata: {\"chunk\":\"partial\"}\n\n",
                        )
                    } else {
                        ("application/json", "{\"data\":")
                    };
                    stream.write_all(format!("HTTP/1.1 {status} Test\r\nContent-Type: {content_type}\r\nContent-Length: 1000\r\nConnection: close\r\n\r\n{partial}").as_bytes()).await.unwrap();
                    let _ = headers_sent.send(());
                    return matches!(
                        tokio::time::timeout(Duration::from_secs(2), stream.read(&mut chunk)).await,
                        Ok(Ok(0)) | Ok(Err(_))
                    );
                }
            }
            unreachable!()
        });
        (origin, headers_seen, server)
    }

    #[test]
    fn audit_hosted_json_cancellation_drops_body_after_headers() {
        rt().block_on(async {
            for (route_id, path, status) in [
                (HOSTED_ROUTE_NAME, HOSTED_GENERATE_NAME_PATH, 200),
                (HOSTED_ROUTE_NAME, HOSTED_GENERATE_NAME_PATH, 500),
                (HOSTED_ROUTE_DETAILS, HOSTED_GENERATE_DETAILS_PATH, 200),
                (HOSTED_ROUTE_DETAILS, HOSTED_GENERATE_DETAILS_PATH, 500),
                (
                    HOSTED_ROUTE_SUBLIMATION,
                    HOSTED_GENERATE_SUBLIMATION_PATH,
                    200,
                ),
                (
                    HOSTED_ROUTE_SUBLIMATION,
                    HOSTED_GENERATE_SUBLIMATION_PATH,
                    500,
                ),
            ] {
                let (origin, headers_seen, server) = delayed_hosted_body_server(status, path).await;
                let state = CloudState::with_origin(&origin);
                let secrets = MemorySecrets::new();
                let registry = crate::ai::RequestRegistry::default();
                let mut request = hosted_json_request();
                request.route_id = route_id.into();
                if route_id == HOSTED_ROUTE_NAME {
                    request.body = serde_json::json!({"name":"小满"});
                }
                let operation = hosted_ai_request(&state, &secrets, &registry, request);
                tokio::pin!(operation);
                tokio::select! {
                    result = &mut operation => panic!("body should remain pending: {result:?}"),
                    _ = headers_seen => {},
                }
                tokio::select! {
                    result = &mut operation => panic!("body should remain pending: {result:?}"),
                    _ = tokio::time::sleep(Duration::from_millis(30)) => {},
                }
                assert!(registry.cancel("req-json-1"));
                let cancelled =
                    tokio::time::timeout(Duration::from_millis(500), &mut operation).await;
                assert!(
                    cancelled.is_ok(),
                    "cancel must not wait for the response body or its 120s timeout, HTTP {status}"
                );
                assert_eq!(
                    cancelled.unwrap().unwrap_err().code,
                    CloudErrorCode::Cancelled
                );
                assert_eq!(registry.len(), 0);
                assert!(
                    server.await.unwrap(),
                    "cancel must close the upstream socket"
                );
            }
        });
    }

    #[test]
    fn audit_hosted_stream_cancellation_drops_slow_success_and_error_bodies() {
        rt().block_on(async {
            for (route_id, path, status) in [
                (
                    HOSTED_ROUTE_DETAILS_STREAM,
                    HOSTED_GENERATE_DETAILS_STREAM_PATH,
                    500,
                ),
                (
                    HOSTED_ROUTE_SUBLIMATION_STREAM,
                    HOSTED_GENERATE_SUBLIMATION_STREAM_PATH,
                    200,
                ),
                (
                    HOSTED_ROUTE_SUBLIMATION_STREAM,
                    HOSTED_GENERATE_SUBLIMATION_STREAM_PATH,
                    500,
                ),
            ] {
                let (origin, headers_seen, server) = delayed_hosted_body_server(status, path).await;
                let state = CloudState::with_origin(&origin);
                let secrets = MemorySecrets::new();
                let registry = crate::ai::RequestRegistry::default();
                let sink = VecSink::new();
                let mut request = hosted_request();
                request.route_id = route_id.into();
                let operation = stream_hosted_ai(&state, &secrets, &registry, request, &sink);
                tokio::pin!(operation);
                tokio::select! {
                    result = &mut operation => panic!("body should remain pending: {result:?}"),
                    _ = headers_seen => {},
                }
                tokio::select! {
                    result = &mut operation => panic!("body should remain pending: {result:?}"),
                    _ = tokio::time::sleep(Duration::from_millis(30)) => {},
                }
                assert!(registry.cancel("req-1"));
                let cancelled =
                    tokio::time::timeout(Duration::from_millis(500), &mut operation).await;
                assert!(
                    cancelled.is_ok(),
                    "cancel must interrupt the diagnostic body reader"
                );
                assert!(cancelled.unwrap().is_ok());
                {
                    let events = sink.events.lock().unwrap();
                    assert_eq!(
                        events
                            .iter()
                            .filter(|event| is_hosted_terminal_event(event))
                            .count(),
                        1
                    );
                    assert_eq!(events.last().unwrap().event, "error");
                    assert_eq!(events.last().unwrap().data["code"], "cancelled");
                }
                assert_eq!(registry.len(), 0);
                assert!(
                    server.await.unwrap(),
                    "cancel must close the upstream socket"
                );
            }
        });
    }

    /* ── 数据卡库固定路由通路（D5.0e） ────────────────────────────────── */

    fn card_request(route_id: &str) -> CloudRouteRequest {
        let operation = owned_card_operation(route_id);
        CloudRouteRequest {
            expected_user_id: operation.map(|_| 7),
            route_id: route_id.to_string(),
            query: if operation == Some(OwnedCardOperation::DeletePreview) {
                Some(std::collections::BTreeMap::from([
                    ("scope".into(), "active".into()),
                    ("id".into(), "owned-card".into()),
                ]))
            } else if matches!(
                operation,
                Some(OwnedCardOperation::ReplacementTarget | OwnedCardOperation::RecycleDetail)
            ) {
                Some(std::collections::BTreeMap::from([(
                    "id".into(),
                    "owned-card".into(),
                )]))
            } else {
                None
            },
            body: match operation {
                Some(OwnedCardOperation::Restore) => Some(
                    serde_json::json!({"expectedUserId":7,"id":"owned-card","version":"a".repeat(64)}),
                ),
                Some(OwnedCardOperation::SoftDelete | OwnedCardOperation::PurgeActive) => {
                    Some(serde_json::json!({"id":"owned-card","version":"a".repeat(64)}))
                }
                Some(OwnedCardOperation::PurgeRecycle) => Some(
                    serde_json::json!({"targets":[{"id":"recycled-card","version":"a".repeat(64)}]}),
                ),
                Some(OwnedCardOperation::Create) => Some(
                    serde_json::json!({"type":"character","name":"draft","description":"","data":{},"isPublic":false}),
                ),
                Some(OwnedCardOperation::Replace) => Some(
                    serde_json::json!({"id":"owned-card","type":"character","expectedVersion":"a".repeat(64),"data":{}}),
                ),
                Some(OwnedCardOperation::Metadata) => Some(
                    serde_json::json!({"id":"owned-card","expectedVersion":"a".repeat(64),"name":"metadata-name","description":"metadata-description","isPublic":0}),
                ),
                _ => None,
            },
        }
    }

    /// K1 公开缓存的测试实例：临时目录 + 退出时清理。
    struct TestCache {
        dir: std::path::PathBuf,
        cache: crate::public_cache::PublicReadCache,
    }

    impl TestCache {
        fn new(label: &str) -> Self {
            static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let unique = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "mahoshojo-cloud-cache-{label}-{}-{unique}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("create cache dir");
            let cache = crate::public_cache::PublicReadCache::at(&dir);
            Self { dir, cache }
        }

        fn get(&self) -> &crate::public_cache::PublicReadCache {
            &self.cache
        }

        /// K1-r1：native 初始态是「策略尚未确认」——正缓存在第一次策略推送
        /// 之前一律暂停。需要正写入的用例必须先显式确认策略。
        fn enable_capture(&self) {
            self.cache
                .apply_policy(crate::public_cache::PublicCachePolicyDto {
                    capture_enabled: true,
                    max_bytes: crate::public_cache::CacheBudget::Limited(
                        crate::public_cache::DEFAULT_BUDGET_BYTES,
                    ),
                    when_full: crate::public_cache::CacheWhenFull::Pause,
                })
                .expect("apply capture-enabled policy");
        }
    }

    impl Drop for TestCache {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn stored_test_session() -> StoredSession {
        StoredSession {
            cookie: "better-auth.session_token=native.tok".to_string(),
            activity_token: None,
            auth_key: None,
            session_expires_at: Some("2026-10-12T00:00:00Z".to_string()),
            account: CloudAccountRecord {
                user_id: 7,
                username: "homura".to_string(),
                display_name: None,
            },
        }
    }

    fn owned_fixture() -> serde_json::Value {
        serde_json::from_str(include_str!(
            "../../../../packages/contracts/fixtures/desktop-cloud.json"
        ))
        .unwrap()
    }

    #[test]
    fn card_library_restore_fixed_route_and_bounded_response() {
        rt().block_on(async {
            let route = lookup_cloud_route(CARD_LIBRARY_ROUTES, "data-cards.restore").unwrap();
            assert_eq!(route.method, reqwest::Method::POST);
            assert_eq!(route.path, "/api/data-cards/restore-owned");
            assert_eq!(route.auth, CloudRouteAuth::Required);
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("restore-response-budget");
            store_session(&secrets, &stored_test_session()).unwrap();
            *server.card_response_override.lock().unwrap() = Some((
                200,
                serde_json::json!({"padding": "x".repeat(CARD_LIBRARY_RESPONSE_MAX_BYTES)})
                    .to_string(),
            ));
            let error = cloud_card_library_request(
                &state,
                &secrets,
                cache.get(),
                card_request("data-cards.restore"),
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidResponse);
            assert_eq!(server.card_request_count.load(Ordering::SeqCst), 1);
        });
    }

    #[test]
    fn card_library_deletion_request_fixture_preserves_exact_targets_and_rejects_before_network() {
        rt().block_on(async {
            let fixture = owned_fixture();
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("deletion-request-fixture");
            store_session(&secrets, &stored_test_session()).unwrap();
            for wire in ["deletionRequests", "restoreRequests"]
                .iter()
                .flat_map(|suite| fixture["cardLibrary"][*suite]["valid"].as_array().unwrap())
            {
                let mut request: CloudRouteRequest = serde_json::from_value(wire.clone()).unwrap();
                let operation = owned_card_operation(&request.route_id).unwrap();
                prepare_owned_card_request(&mut request, operation, 7).unwrap();
                if operation == OwnedCardOperation::DeletePreview {
                    let mut expected = wire["query"].clone();
                    expected["expectedUserId"] = serde_json::json!("7");
                    assert_eq!(
                        serde_json::to_value(request.query.unwrap()).unwrap(),
                        expected
                    );
                    assert!(request.body.is_none());
                } else {
                    let mut expected = wire["body"].clone();
                    expected["expectedUserId"] = serde_json::json!(7);
                    assert_eq!(request.body.unwrap(), expected);
                    assert!(request.query.is_none());
                }
            }
            for wire in ["deletionRequests", "restoreRequests"]
                .iter()
                .flat_map(|suite| {
                    fixture["cardLibrary"][*suite]["invalid"]
                        .as_array()
                        .unwrap()
                })
            {
                if let Ok(request) = serde_json::from_value::<CloudRouteRequest>(wire.clone()) {
                    let error = cloud_card_library_request(&state, &secrets, cache.get(), request)
                        .await
                        .unwrap_err();
                    assert_eq!(error.code, CloudErrorCode::InvalidRequest, "{wire}");
                }
            }
            assert_eq!(server.card_request_count.load(Ordering::SeqCst), 0);
        });
    }

    #[test]
    fn card_library_deletion_response_fixture_requires_exact_owner_operation_and_id_set() {
        rt().block_on(async {
            let fixture = owned_fixture();
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("deletion-response-fixture");
            cache.enable_capture();
            store_session(&secrets, &stored_test_session()).unwrap();
            let mut count = 0;
            for category in ["valid", "invalid"] {
                for wire in ["deletionResponses", "restoreResponses"]
                    .iter()
                    .flat_map(|suite| fixture["cardLibrary"][*suite][category].as_array().unwrap())
                {
                    let request: CloudRouteRequest =
                        serde_json::from_value(wire["request"].clone()).unwrap();
                    let route = lookup_cloud_route(CARD_LIBRARY_ROUTES, &request.route_id).unwrap();
                    *server.card_response_override.lock().unwrap() = Some((
                        wire["status"].as_u64().unwrap() as u16,
                        wire["body"].to_string(),
                    ));
                    let result =
                        cloud_card_library_request(&state, &secrets, cache.get(), request).await;
                    if category == "valid" {
                        let response = result.unwrap();
                        assert_eq!(response.body, wire["body"]);
                        assert!(response.cache.is_none());
                    } else {
                        assert_eq!(
                            result.unwrap_err().code,
                            CloudErrorCode::InvalidResponse,
                            "{wire}"
                        );
                    }
                    let (target, head, body) =
                        server.last_card_request.lock().unwrap().clone().unwrap();
                    assert!(head.starts_with(&format!("{} {}", route.method, route.path)));
                    assert!(head.contains("better-auth.session_token=native.tok"));
                    let url = url::Url::parse(&format!("http://localhost{target}")).unwrap();
                    assert_eq!(url.path(), route.path);
                    if route.method == reqwest::Method::GET {
                        let query: std::collections::BTreeMap<_, _> =
                            url.query_pairs().into_owned().collect();
                        let mut expected = wire["request"]["query"].clone();
                        expected["expectedUserId"] = serde_json::json!("7");
                        assert_eq!(serde_json::to_value(query).unwrap(), expected);
                        assert!(body.is_none());
                    } else {
                        assert_eq!(url.query(), None);
                        let mut expected = wire["request"]["body"].clone();
                        expected["expectedUserId"] = serde_json::json!(7);
                        assert_eq!(body.unwrap(), expected);
                    }
                    count += 1;
                    assert_eq!(server.card_request_count.load(Ordering::SeqCst), count);
                }
            }
            assert_eq!(cache.get().stats().unwrap().summary_count, 0);
        });
    }

    #[test]
    fn card_library_owned_success_survives_derived_credential_writeback() {
        rt().block_on(async {
            let fixture = owned_fixture();
            for suite in ["deletionResponses", "restoreResponses"] {
                for wire in fixture["cardLibrary"][suite]["valid"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .take(8)
                {
                    let server = spawn_mock_server();
                    let state = CloudState::with_origin(&server.origin);
                    let secrets = MemorySecrets::new();
                    let cache = TestCache::new("derived-credential-writeback");
                    store_session(&secrets, &stored_test_session()).unwrap();
                    let snapshot = load_session_snapshot(&state, &secrets).unwrap().unwrap();
                    *server.card_response_override.lock().unwrap() =
                        Some((200, wire["body"].to_string()));
                    let (release, wait) = std::sync::mpsc::channel();
                    *server.card_reply_gate.lock().unwrap() = Some(wait);
                    let fill = async {
                        tokio::time::timeout(Duration::from_secs(3), async {
                            while server.last_card_request.lock().unwrap().is_none() {
                                tokio::time::sleep(Duration::from_millis(5)).await;
                            }
                        })
                        .await
                        .unwrap();
                        persist_session_credentials(
                            &state,
                            &secrets,
                            &snapshot,
                            &SessionCredentials {
                                activity_token: Some("synthetic-only".into()),
                                auth_key: Some("synthetic-key".into()),
                            },
                        )
                        .unwrap();
                        release.send(()).unwrap();
                    };
                    let request = serde_json::from_value(wire["request"].clone()).unwrap();
                    let (result, ()) = tokio::join!(
                        cloud_card_library_request(&state, &secrets, cache.get(), request),
                        fill
                    );
                    assert_eq!(result.unwrap().status, 200);
                    assert_eq!(server.card_request_count.load(Ordering::SeqCst), 1);
                }
            }
        });
    }

    #[test]
    fn card_library_deletion_late_success_is_rejected_after_logout_owner_change_or_same_byte_login()
    {
        rt().block_on(async {
            let fixture = owned_fixture();
            for wire in ["deletionResponses", "restoreResponses"]
                .iter()
                .flat_map(|suite| {
                    fixture["cardLibrary"][*suite]["valid"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .take(8)
                })
            {
                for next_owner in [None, Some(7), Some(8)] {
                    let server = spawn_mock_server();
                    let state = CloudState::with_origin(&server.origin);
                    let secrets = MemorySecrets::new();
                    let cache = TestCache::new("deletion-late-success");
                    store_session(&secrets, &stored_test_session()).unwrap();
                    *server.card_response_override.lock().unwrap() =
                        Some((200, wire["body"].to_string()));
                    let (release, wait) = std::sync::mpsc::channel();
                    *server.card_reply_gate.lock().unwrap() = Some(wait);
                    let change = async {
                        tokio::time::timeout(Duration::from_secs(3), async {
                            while server.last_card_request.lock().unwrap().is_none() {
                                tokio::time::sleep(Duration::from_millis(5)).await;
                            }
                        })
                        .await
                        .unwrap();
                        if let Some(owner) = next_owner {
                            let mut session = stored_test_session();
                            session.account.user_id = owner;
                            store_login_session(&state, &secrets, &session).unwrap();
                        } else {
                            let _guard = account_session_gate().unwrap();
                            state.account_epoch.fetch_add(1, Ordering::SeqCst);
                            secrets.delete(ACCOUNT_SESSION_REF).unwrap();
                        }
                        release.send(()).unwrap();
                    };
                    let request = serde_json::from_value(wire["request"].clone()).unwrap();
                    let (result, ()) = tokio::join!(
                        cloud_card_library_request(&state, &secrets, cache.get(), request),
                        change
                    );
                    assert_eq!(result.unwrap_err().code, CloudErrorCode::NotAuthenticated);
                    assert_eq!(
                        load_session(&secrets)
                            .unwrap()
                            .map(|session| session.account.user_id),
                        next_owner
                    );
                    assert_eq!(server.card_request_count.load(Ordering::SeqCst), 1);
                }
            }
        });
    }

    #[test]
    fn card_library_recycle_request_golden_is_strict_and_never_dispatches_invalid_input() {
        rt().block_on(async {
            let fixture = owned_fixture();
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("recycle-request-fixture");
            store_session(&secrets, &stored_test_session()).unwrap();
            for wire in fixture["cardLibrary"]["recycleRequests"]["valid"]
                .as_array()
                .unwrap()
            {
                let mut request: CloudRouteRequest = serde_json::from_value(wire.clone()).unwrap();
                let operation = owned_card_operation(&request.route_id).unwrap();
                prepare_owned_card_request(&mut request, operation, 7).unwrap();
                let query = request.query.unwrap();
                assert_eq!(query["expectedUserId"], "7");
                assert!(request.body.is_none());
                if operation == OwnedCardOperation::RecycleDetail {
                    assert_eq!(query["id"], "owned-card");
                    assert_eq!(query.len(), 2);
                } else {
                    assert!(canonical_recycle_number(&query["limit"], 1, 24));
                    assert!(canonical_recycle_number(
                        &query["offset"],
                        0,
                        MAX_SAFE_USER_ID - 24
                    ));
                }
            }
            for wire in fixture["cardLibrary"]["recycleRequests"]["invalid"]
                .as_array()
                .unwrap()
            {
                if let Ok(request) = serde_json::from_value::<CloudRouteRequest>(wire.clone()) {
                    let error = cloud_card_library_request(&state, &secrets, cache.get(), request)
                        .await
                        .unwrap_err();
                    assert_eq!(error.code, CloudErrorCode::InvalidRequest, "{wire}");
                }
            }
            for route in [
                "data-cards.recycle.query",
                "data-cards.recycle-detail.query",
            ] {
                let mut wrong_owner = card_request(route);
                wrong_owner.expected_user_id = Some(8);
                assert_eq!(
                    cloud_card_library_request(&state, &secrets, cache.get(), wrong_owner)
                        .await
                        .unwrap_err()
                        .code,
                    CloudErrorCode::NotAuthenticated
                );
            }
            for route in [
                "data-cards.recycle.restore",
                "data-cards.recycle.delete",
                "data-cards.recycle.purge",
            ] {
                assert_eq!(
                    cloud_card_library_request(&state, &secrets, cache.get(), card_request(route))
                        .await
                        .unwrap_err()
                        .code,
                    CloudErrorCode::InvalidRequest
                );
            }
            assert_eq!(server.card_request_count.load(Ordering::SeqCst), 0);
        });
    }

    #[test]
    fn card_library_recycle_response_golden_checks_owner_tombstone_projection_and_id() {
        rt().block_on(async {
            let fixture = owned_fixture();
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("recycle-response-fixture");
            cache.enable_capture();
            store_session(&secrets, &stored_test_session()).unwrap();
            let mut count = 0;
            for category in ["valid", "invalid"] {
                for wire in fixture["cardLibrary"]["recycleResponses"][category]
                    .as_array()
                    .unwrap()
                {
                    let request: CloudRouteRequest =
                        serde_json::from_value(wire["request"].clone()).unwrap();
                    let route = lookup_cloud_route(CARD_LIBRARY_ROUTES, &request.route_id).unwrap();
                    *server.card_response_override.lock().unwrap() = Some((
                        wire["status"].as_u64().unwrap() as u16,
                        wire["body"].to_string(),
                    ));
                    let result =
                        cloud_card_library_request(&state, &secrets, cache.get(), request).await;
                    if category == "valid" {
                        let response = result.unwrap();
                        assert_eq!(response.body, wire["body"]);
                        assert!(response.cache.is_none());
                        let serialized = serde_json::to_string(&response).unwrap();
                        assert!(!serialized.contains("session_token"));
                    } else {
                        assert_eq!(
                            result.unwrap_err().code,
                            CloudErrorCode::InvalidResponse,
                            "{wire}"
                        );
                    }
                    let (target, head, body) =
                        server.last_card_request.lock().unwrap().clone().unwrap();
                    assert!(head.starts_with(&format!("GET {}?", route.path)));
                    assert!(head.contains("better-auth.session_token=native.tok"));
                    assert!(body.is_none());
                    let url = url::Url::parse(&format!("http://localhost{target}")).unwrap();
                    let query: std::collections::BTreeMap<_, _> =
                        url.query_pairs().into_owned().collect();
                    assert_eq!(query["expectedUserId"], "7");
                    count += 1;
                    assert_eq!(server.card_request_count.load(Ordering::SeqCst), count);
                }
            }
            assert_eq!(cache.get().stats().unwrap().summary_count, 0);
        });
    }

    #[test]
    fn card_library_recycle_only_detail_has_bounded_escaping_budget() {
        rt().block_on(async {
            let fixture = owned_fixture();
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("recycle-response-budget");
            store_session(&secrets, &stored_test_session()).unwrap();
            let mut detail = fixture["cardLibrary"]["recycleResponses"]["valid"][1]["body"].clone();
            detail["card"]["data"] = serde_json::json!("\0".repeat(RECYCLE_CARD_DATA_MAX_BYTES));
            let wire = detail.to_string();
            assert!(wire.len() > CARD_LIBRARY_RESPONSE_MAX_BYTES);
            assert!(wire.len() < RECYCLE_DETAIL_RESPONSE_MAX_BYTES);
            *server.card_response_override.lock().unwrap() = Some((200, wire));
            let response = cloud_card_library_request(
                &state,
                &secrets,
                cache.get(),
                card_request("data-cards.recycle-detail.query"),
            )
            .await
            .unwrap();
            assert_eq!(
                response.body["card"]["data"].as_str().unwrap().len(),
                RECYCLE_CARD_DATA_MAX_BYTES
            );
            for data in [
                "x".repeat(RECYCLE_CARD_DATA_MAX_BYTES + 1),
                "字".repeat(350000),
            ] {
                detail["card"]["data"] = serde_json::json!(data);
                *server.card_response_override.lock().unwrap() = Some((200, detail.to_string()));
                assert_eq!(
                    cloud_card_library_request(
                        &state,
                        &secrets,
                        cache.get(),
                        card_request("data-cards.recycle-detail.query")
                    )
                    .await
                    .unwrap_err()
                    .code,
                    CloudErrorCode::InvalidResponse
                );
            }
            detail["card"]["data"] = serde_json::json!("{}");
            detail["card"]["name"] =
                serde_json::json!("x".repeat(RECYCLE_DETAIL_RESPONSE_MAX_BYTES));
            *server.card_response_override.lock().unwrap() = Some((200, detail.to_string()));
            assert_eq!(
                cloud_card_library_request(
                    &state,
                    &secrets,
                    cache.get(),
                    card_request("data-cards.recycle-detail.query")
                )
                .await
                .unwrap_err()
                .code,
                CloudErrorCode::InvalidResponse
            );
            let mut page = fixture["cardLibrary"]["recycleResponses"]["valid"][0]["body"].clone();
            page["cards"][0]["name"] =
                serde_json::json!("x".repeat(CARD_LIBRARY_RESPONSE_MAX_BYTES));
            *server.card_response_override.lock().unwrap() = Some((200, page.to_string()));
            assert_eq!(
                cloud_card_library_request(
                    &state,
                    &secrets,
                    cache.get(),
                    card_request("data-cards.recycle.query")
                )
                .await
                .unwrap_err()
                .code,
                CloudErrorCode::InvalidResponse
            );
            assert_eq!(server.card_request_count.load(Ordering::SeqCst), 5);
        });
    }

    #[test]
    fn card_library_recycle_rejects_late_success_after_same_byte_relogin_or_owner_change() {
        rt().block_on(async {
            for route in [
                "data-cards.recycle.query",
                "data-cards.recycle-detail.query",
            ] {
                for owner in [7, 8] {
                    let fixture = owned_fixture();
                    let server = spawn_mock_server();
                    let state = CloudState::with_origin(&server.origin);
                    let secrets = MemorySecrets::new();
                    let cache = TestCache::new("recycle-late-success");
                    store_session(&secrets, &stored_test_session()).unwrap();
                    let index = usize::from(route == "data-cards.recycle-detail.query");
                    *server.card_response_override.lock().unwrap() = Some((
                        200,
                        fixture["cardLibrary"]["recycleResponses"]["valid"][index]["body"]
                            .to_string(),
                    ));
                    let (release, wait) = std::sync::mpsc::channel();
                    *server.card_reply_gate.lock().unwrap() = Some(wait);
                    let change = async {
                        tokio::time::timeout(Duration::from_secs(3), async {
                            while server.last_card_request.lock().unwrap().is_none() {
                                tokio::time::sleep(Duration::from_millis(5)).await;
                            }
                        })
                        .await
                        .unwrap();
                        let mut session = stored_test_session();
                        session.account.user_id = owner;
                        store_login_session(&state, &secrets, &session).unwrap();
                        release.send(()).unwrap();
                    };
                    let (result, ()) = tokio::join!(
                        cloud_card_library_request(
                            &state,
                            &secrets,
                            cache.get(),
                            card_request(route)
                        ),
                        change
                    );
                    assert_eq!(result.unwrap_err().code, CloudErrorCode::NotAuthenticated);
                    assert_eq!(
                        load_session(&secrets).unwrap().unwrap().account.user_id,
                        owner
                    );
                    assert_eq!(server.card_request_count.load(Ordering::SeqCst), 1);
                }
            }
        });
    }

    #[test]
    fn card_library_owned_requests_match_shared_fixture_and_send_no_invalid_requests() {
        rt().block_on(async {
            let fixture = owned_fixture();
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("owned-request-fixture");
            store_session(&secrets, &stored_test_session()).unwrap();
            for wire in fixture["cardLibrary"]["ownedRequests"]["valid"]
                .as_array()
                .unwrap()
            {
                let mut request: CloudRouteRequest = serde_json::from_value(wire.clone()).unwrap();
                let operation = owned_card_operation(&request.route_id).unwrap();
                prepare_owned_card_request(&mut request, operation, 7).unwrap();
                if operation == OwnedCardOperation::ReplacementTarget {
                    assert_eq!(request.query.as_ref().unwrap()["expectedUserId"], "7");
                } else {
                    assert_eq!(request.body.as_ref().unwrap()["expectedUserId"], 7);
                    if operation == OwnedCardOperation::Metadata {
                        let body = request.body.as_ref().unwrap();
                        assert_eq!(
                            body["name"],
                            trim_card_id(wire["body"]["name"].as_str().unwrap())
                        );
                        assert_eq!(body["description"], wire["body"]["description"]);
                        assert_eq!(body["isPublic"], wire["body"]["isPublic"]);
                        assert_eq!(body.as_object().unwrap().len(), 6);
                    }
                }
            }
            for wire in fixture["cardLibrary"]["ownedRequests"]["invalid"]
                .as_array()
                .unwrap()
            {
                if let Ok(request) = serde_json::from_value::<CloudRouteRequest>(wire.clone()) {
                    let error = cloud_card_library_request(&state, &secrets, cache.get(), request)
                        .await
                        .unwrap_err();
                    assert_eq!(error.code, CloudErrorCode::InvalidRequest, "{wire}");
                }
            }
            assert_eq!(
                server
                    .card_request_count
                    .load(std::sync::atomic::Ordering::SeqCst),
                0
            );
        });
    }

    #[test]
    fn card_library_owned_success_and_invalid_acknowledgements_match_shared_fixture() {
        rt().block_on(async {
            let fixture = owned_fixture();
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("owned-response-fixture");
            store_session(&secrets, &stored_test_session()).unwrap();
            let mut count = 0;
            for category in ["valid", "invalid"] {
                for wire in fixture["cardLibrary"]["ownedResponses"][category]
                    .as_array()
                    .unwrap()
                {
                    let request: CloudRouteRequest =
                        serde_json::from_value(wire["request"].clone()).unwrap();
                    let route = lookup_cloud_route(CARD_LIBRARY_ROUTES, &request.route_id).unwrap();
                    *server.card_response_override.lock().unwrap() = Some((
                        wire["status"].as_u64().unwrap() as u16,
                        wire["body"].to_string(),
                    ));
                    let result =
                        cloud_card_library_request(&state, &secrets, cache.get(), request).await;
                    if category == "valid" {
                        let response = result.unwrap();
                        assert_eq!(response.body, wire["body"]);
                        assert!(response.cache.is_none());
                    } else {
                        assert_eq!(
                            result.unwrap_err().code,
                            CloudErrorCode::InvalidResponse,
                            "{wire}"
                        );
                    }
                    let (target, head, body) =
                        server.last_card_request.lock().unwrap().clone().unwrap();
                    assert!(head.starts_with(&format!("{} {}", route.method, route.path)));
                    let url = url::Url::parse(&format!("http://localhost{target}")).unwrap();
                    assert_eq!(url.path(), route.path);
                    if route.method == reqwest::Method::GET {
                        let query: std::collections::BTreeMap<_, _> =
                            url.query_pairs().into_owned().collect();
                        assert_eq!(query.len(), 2);
                        assert_eq!(query["expectedUserId"], "7");
                        assert_eq!(query["id"], "owned-card");
                        assert!(body.is_none());
                    } else {
                        let body = body.unwrap();
                        assert_eq!(body["expectedUserId"], 7);
                        if route.id == "data-cards.metadata" {
                            assert_eq!(body.as_object().unwrap().len(), 6);
                            assert!(body.get("data").is_none());
                            assert!(body.get("type").is_none());
                            assert_eq!(body["name"], "metadata-name");
                            assert_eq!(body["description"], "metadata-description");
                            assert_eq!(body["isPublic"], 0);
                        } else {
                            assert_eq!(body["data"]["nested"]["preserved"], true);
                        }
                        if route.method == reqwest::Method::PUT {
                            if route.id == "data-cards.replace" {
                                assert_eq!(body.as_object().unwrap().len(), 5);
                            }
                            assert_eq!(body["id"], "owned-card");
                            assert_eq!(body["expectedVersion"], "a".repeat(64));
                        }
                    }
                    assert!(head.contains("better-auth.session_token=native.tok"));
                    count += 1;
                    assert_eq!(
                        server
                            .card_request_count
                            .load(std::sync::atomic::Ordering::SeqCst),
                        count
                    );
                }
            }
        });
    }

    #[test]
    fn card_library_owned_errors_do_not_retry_redirect_or_fallback() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("owned-no-replay");
            store_session(&secrets, &stored_test_session()).unwrap();
            *server.card_extra_headers.lock().unwrap() =
                vec![("Location".into(), "/api/data-cards".into())];
            let mut count = 0;
            for route in [
                "data-cards.create",
                "data-cards.replace",
                "data-cards.metadata",
                "data-cards.delete-preview.query",
                "data-cards.soft-delete",
                "data-cards.purge-active",
                "data-cards.purge-recycle",
                "data-cards.restore",
                "data-cards.replace-target.query",
                "data-cards.recycle.query",
                "data-cards.recycle-detail.query",
            ] {
                for status in [307, 308, 400, 401, 403, 404, 405, 409, 413, 429, 500, 503] {
                    *server.card_response_override.lock().unwrap() =
                        Some((status, r#"{"success":false,"error":"rejected"}"#.into()));
                    let response = cloud_card_library_request(
                        &state,
                        &secrets,
                        cache.get(),
                        card_request(route),
                    )
                    .await
                    .unwrap();
                    assert_eq!(response.status, status);
                    count += 1;
                    assert_eq!(
                        server
                            .card_request_count
                            .load(std::sync::atomic::Ordering::SeqCst),
                        count
                    );
                    let (target, _, _) = server.last_card_request.lock().unwrap().clone().unwrap();
                    assert_eq!(
                        target.split('?').next(),
                        Some(lookup_cloud_route(CARD_LIBRARY_ROUTES, route).unwrap().path)
                    );
                    assert_eq!(load_session(&secrets).unwrap().unwrap().account.user_id, 7);
                }
            }
        });
    }

    #[test]
    fn card_library_owned_dropping_inflight_response_closes_socket_without_replay() {
        rt().block_on(async {
            for route_id in ["data-cards.create", "data-cards.replace", "data-cards.metadata", "data-cards.soft-delete", "data-cards.purge-active", "data-cards.purge-recycle", "data-cards.restore"] {
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let state = CloudState::with_origin(&format!("http://{}", listener.local_addr().unwrap()));
                let secrets = MemorySecrets::new();
                let cache = TestCache::new("owned-drop-inflight");
                store_session(&secrets, &stored_test_session()).unwrap();
                let (headers_sent, headers_seen) = oneshot::channel();
                let server = tokio::spawn(async move {
                    let (mut stream, _) = listener.accept().await.unwrap();
                    let mut bytes = Vec::new();
                    let mut chunk = [0u8; 4096];
                    let head_end = loop {
                        let read = stream.read(&mut chunk).await.unwrap();
                        assert!(read > 0);
                        bytes.extend_from_slice(&chunk[..read]);
                        if let Some(end) = find_subslice(&bytes, b"\r\n\r\n") { break end + 4; }
                    };
                    let head = String::from_utf8_lossy(&bytes[..head_end]);
                    let length = head.lines().find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length:").map(|value| value.trim().parse::<usize>().unwrap())).unwrap();
                    while bytes.len() < head_end + length {
                        let read = stream.read(&mut chunk).await.unwrap();
                        assert!(read > 0);
                        bytes.extend_from_slice(&chunk[..read]);
                    }
                    // 上游可能已经写入；取消只停止等待，不表示撤销，也不能重放。
                    stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{").await.unwrap();
                    headers_sent.send(()).unwrap();
                    let closed = tokio::time::timeout(Duration::from_secs(1), stream.read(&mut chunk)).await;
                    assert!(matches!(closed, Ok(Ok(0)) | Ok(Err(_))), "drop must close the pending response socket");
                    assert!(tokio::time::timeout(Duration::from_millis(150), listener.accept()).await.is_err(), "cancelled mutation must not replay");
                });
                let mut operation = Box::pin(cloud_card_library_request(&state, &secrets, cache.get(), card_request(route_id)));
                tokio::select! {
                    result = &mut operation => panic!("body should still be pending: {result:?}"),
                    _ = headers_seen => {},
                }
                drop(operation);
                server.await.unwrap();
                assert_eq!(load_session(&secrets).unwrap().unwrap().account.user_id, 7);
            }
        });
    }

    #[test]
    fn card_library_owned_explicit_replacement_preserves_snapshot_and_does_not_retry_conflict() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("replace-version-conflict");
            store_session(&secrets, &stored_test_session()).unwrap();
            *server.card_response_override.lock().unwrap() = Some((200, serde_json::json!({"success":true,"id":"owned-card","accountFenceVersion":1,"ownerUserId":7,"replacementVersion":1,"pendingReview":false}).to_string()));
            cloud_card_library_request(&state, &secrets, cache.get(), card_request("data-cards.replace")).await.unwrap();
            *server.card_response_override.lock().unwrap() = Some((409, r#"{"error":"TARGET_CHANGED"}"#.into()));
            let response = cloud_card_library_request(&state, &secrets, cache.get(), card_request("data-cards.replace")).await.unwrap();
            assert_eq!(response.status, 409);
            assert_eq!(response.body["error"], "TARGET_CHANGED");
            let (_, head, body) = server.last_card_request.lock().unwrap().clone().unwrap();
            assert!(head.starts_with("PUT /api/data-cards/replace-owned HTTP/1.1"));
            assert_eq!(body.unwrap()["expectedVersion"], "a".repeat(64));
            assert_eq!(server.card_request_count.load(std::sync::atomic::Ordering::SeqCst), 2);
        });
    }

    #[test]
    fn card_library_metadata_sends_only_normalized_metadata_and_preserves_conflict_snapshot() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("metadata-conflict");
            store_session(&secrets, &stored_test_session()).unwrap();
            *server.card_response_override.lock().unwrap() =
                Some((409, r#"{"error":"TARGET_CHANGED"}"#.into()));
            for (index, visibility) in [-1, 0, 1].into_iter().enumerate() {
                let mut request = card_request("data-cards.metadata");
                let body = request.body.as_mut().unwrap();
                body["id"] = serde_json::json!("\u{feff} owned-card \u{feff}");
                body["name"] = serde_json::json!("\u{feff} metadata-name \u{feff}");
                body["description"] = serde_json::json!("  preserve description \n");
                body["isPublic"] = serde_json::json!(visibility);
                let response = cloud_card_library_request(&state, &secrets, cache.get(), request)
                    .await
                    .unwrap();
                assert_eq!(response.status, 409);
                assert_eq!(response.body["error"], "TARGET_CHANGED");
                assert!(response.cache.is_none());
                let (target, head, body) = server.last_card_request.lock().unwrap().clone().unwrap();
                assert_eq!(target, "/api/data-cards/metadata-owned");
                assert!(head.starts_with("PUT /api/data-cards/metadata-owned HTTP/1.1"));
                assert!(head.contains("better-auth.session_token=native.tok"));
                assert_eq!(body.unwrap(), serde_json::json!({
                    "expectedUserId": 7, "id": "owned-card", "expectedVersion": "a".repeat(64),
                    "name": "metadata-name", "description": "  preserve description \n", "isPublic": visibility
                }));
                assert_eq!(server.card_request_count.load(std::sync::atomic::Ordering::SeqCst), index + 1);
            }
        });
    }

    #[test]
    fn card_library_owned_html_errors_keep_status_but_success_requires_ack() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("owned-html-errors");
            store_session(&secrets, &stored_test_session()).unwrap();
            let mut count = 0;
            for route in [
                "data-cards.create",
                "data-cards.replace",
                "data-cards.metadata",
                "data-cards.delete-preview.query",
                "data-cards.soft-delete",
                "data-cards.purge-active",
                "data-cards.purge-recycle",
                "data-cards.restore",
                "data-cards.replace-target.query",
            ] {
                for status in [404, 405, 409, 500, 200, 201] {
                    *server.card_response_override.lock().unwrap() =
                        Some((status, "<html>gateway</html>".into()));
                    let result = cloud_card_library_request(
                        &state,
                        &secrets,
                        cache.get(),
                        card_request(route),
                    )
                    .await;
                    if status >= 400 {
                        let response = result.unwrap();
                        assert_eq!(response.status, status);
                        assert!(response.body.is_null());
                    } else {
                        assert_eq!(result.unwrap_err().code, CloudErrorCode::InvalidResponse);
                    }
                    count += 1;
                    assert_eq!(
                        server
                            .card_request_count
                            .load(std::sync::atomic::Ordering::SeqCst),
                        count
                    );
                    assert_eq!(load_session(&secrets).unwrap().unwrap().account.user_id, 7);
                }
            }
        });
    }

    #[test]
    fn card_library_owned_outbound_ids_use_ecmascript_trim_without_losing_nel() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("owned-id-normalization");
            store_session(&secrets, &stored_test_session()).unwrap();
            *server.card_response_override.lock().unwrap() =
                Some((409, r#"{"error":"TARGET_CHANGED"}"#.into()));
            for route in [
                "data-cards.replace-target.query",
                "data-cards.replace",
                "data-cards.metadata",
            ] {
                for (raw, expected) in [
                    ("\u{feff} owned-card \u{feff}", "owned-card"),
                    ("\u{0085}owned-card\u{0085}", "\u{0085}owned-card\u{0085}"),
                ] {
                    let mut request = card_request(route);
                    if let Some(query) = &mut request.query {
                        query.insert("id".into(), raw.into());
                    } else {
                        request.body.as_mut().unwrap()["id"] =
                            serde_json::Value::String(raw.into());
                    }
                    cloud_card_library_request(&state, &secrets, cache.get(), request)
                        .await
                        .unwrap();
                    let (target, _, body) =
                        server.last_card_request.lock().unwrap().clone().unwrap();
                    if let Some(body) = body {
                        assert_eq!(body["id"], expected);
                    } else {
                        let url = url::Url::parse(&format!("http://localhost{target}")).unwrap();
                        let query: std::collections::BTreeMap<_, _> =
                            url.query_pairs().into_owned().collect();
                        assert_eq!(query["id"], expected);
                    }
                }
            }
        });
    }

    #[test]
    fn card_library_owned_body_null_is_present_but_absent_data_is_rejected() {
        let mut request = card_request("data-cards.replace");
        request.body.as_mut().unwrap()["data"] = serde_json::Value::Null;
        prepare_owned_card_request(&mut request, OwnedCardOperation::Replace, 7).unwrap();
        request
            .body
            .as_mut()
            .unwrap()
            .as_object_mut()
            .unwrap()
            .remove("data");
        assert!(prepare_owned_card_request(&mut request, OwnedCardOperation::Replace, 7).is_err());
    }

    #[test]
    fn card_library_account_fence_wire_matches_contract() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../packages/contracts/fixtures/desktop-cloud.json"
        ))
        .unwrap();
        for wire in fixture["cardLibrary"]["validRequests"].as_array().unwrap() {
            let request: CloudRouteRequest = serde_json::from_value(wire.clone()).unwrap();
            assert_eq!(
                request.expected_user_id,
                wire.get("expectedUserId")
                    .and_then(serde_json::Value::as_f64)
                    .map(|id| id as u64)
            );
            assert!(lookup_cloud_route(CARD_LIBRARY_ROUTES, &request.route_id).is_some());
        }
        for wire in fixture["cardLibrary"]["invalidFenceRequests"]
            .as_array()
            .unwrap()
        {
            assert!(
                serde_json::from_value::<CloudRouteRequest>(wire.clone()).is_err(),
                "{wire}"
            );
        }
    }

    #[test]
    fn card_library_fence_and_capacity_are_fixed_and_fail_closed() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("fenced-capacity");
            for route in [
                "data-cards.create",
                "data-cards.replace-target.query",
                "data-cards.replace",
                "data-cards.metadata",
                "data-cards.delete-preview.query",
                "data-cards.soft-delete",
                "data-cards.purge-active",
                "data-cards.purge-recycle",
                "data-cards.restore",
                "user-capacity.query",
            ] {
                for expected in [Some(7), Some(8)] {
                    let mut request = card_request(route);
                    request.expected_user_id = expected;
                    let error = cloud_card_library_request(&state, &secrets, cache.get(), request)
                        .await
                        .unwrap_err();
                    assert_eq!(error.code, CloudErrorCode::NotAuthenticated);
                }
            }
            store_session(&secrets, &stored_test_session()).unwrap();
            for route in [
                "data-cards.create",
                "data-cards.replace-target.query",
                "data-cards.replace",
                "data-cards.metadata",
                "data-cards.delete-preview.query",
                "data-cards.soft-delete",
                "data-cards.purge-active",
                "data-cards.purge-recycle",
                "data-cards.restore",
                "user-capacity.query",
            ] {
                let mut request = card_request(route);
                request.expected_user_id = Some(8);
                assert_eq!(
                    cloud_card_library_request(&state, &secrets, cache.get(), request)
                        .await
                        .unwrap_err()
                        .code,
                    CloudErrorCode::NotAuthenticated
                );
            }
            assert_eq!(
                server
                    .card_request_count
                    .load(std::sync::atomic::Ordering::SeqCst),
                0
            );
            let mut request = card_request("user-capacity.query");
            request.expected_user_id = Some(7);
            let response = cloud_card_library_request(&state, &secrets, cache.get(), request)
                .await
                .unwrap();
            assert!(response.cache.is_none());
            let (target, head, body) = server.last_card_request.lock().unwrap().clone().unwrap();
            assert_eq!(target, "/api/user-capacity");
            assert!(head.starts_with("GET /api/user-capacity HTTP/1.1"));
            assert!(head.contains("better-auth.session_token=native.tok"));
            assert!(body.is_none());
        });
    }

    #[test]
    fn card_library_create_errors_do_not_retry_redirect_or_clear_session() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("create-no-replay");
            store_session(&secrets, &stored_test_session()).unwrap();
            *server.card_extra_headers.lock().unwrap() = vec![("Location".into(), "/api/data-cards".into())];
            for (index, status) in [400, 401, 403, 413, 429, 500, 503, 307, 200].into_iter().enumerate() {
                let body = if status == 200 { "unparseable" } else { r#"{"success":false,"error":"rejected"}"# };
                *server.card_response_override.lock().unwrap() = Some((status, body.into()));
                let mut request = card_request("data-cards.create");
                request.expected_user_id = Some(7);
                request.body = Some(serde_json::json!({"type":"character", "name":"draft", "description":"", "data":{"nested":{"preserved":true}}, "isPublic":false}));
                let result = cloud_card_library_request(&state, &secrets, cache.get(), request).await;
                if status == 200 {
                    assert_eq!(result.unwrap_err().code, CloudErrorCode::InvalidResponse);
                } else {
                    let response = result.unwrap();
                    assert_eq!(response.status, status);
                    assert_eq!(response.body["success"], false);
                    assert!(response.cache.is_none());
                }
                let (target, head, body) = server.last_card_request.lock().unwrap().clone().unwrap();
                assert_eq!(target, "/api/data-cards/create-owned");
                assert!(head.starts_with("POST /api/data-cards/create-owned HTTP/1.1"));
                let body = body.unwrap();
                assert_eq!(body["isPublic"], false);
                assert_eq!(body["data"]["nested"]["preserved"], true);
                assert_eq!(body["expectedUserId"], 7);
                assert_eq!(server.card_request_count.load(std::sync::atomic::Ordering::SeqCst), index + 1);
                assert_eq!(load_session(&secrets).unwrap().unwrap().account.user_id, 7);
            }
        });
    }

    #[test]
    fn card_library_owned_truncated_responses_are_network_errors_without_replay() {
        rt().block_on(async {
          for route in ["data-cards.create", "data-cards.replace", "data-cards.metadata", "data-cards.replace-target.query", "data-cards.recycle.query", "data-cards.recycle-detail.query", "data-cards.delete-preview.query", "data-cards.soft-delete", "data-cards.purge-active", "data-cards.purge-recycle", "data-cards.restore"] {
            for status in [200, 500] {
            use std::io::{Read, Write};
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let state = CloudState::with_origin(&format!("http://{}", listener.local_addr().unwrap()));
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("create-truncated");
            store_session(&secrets, &stored_test_session()).unwrap();
            let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let observed = count.clone();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                let mut bytes = [0u8; 4096];
                let received = stream.read(&mut bytes).unwrap();
                assert!(received > 0);
                observed.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{{").as_bytes()).unwrap();
                drop(stream);
                listener.set_nonblocking(true).unwrap();
                let deadline = std::time::Instant::now() + Duration::from_millis(200);
                while std::time::Instant::now() < deadline {
                    if listener.accept().is_ok() {
                        observed.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
            });
            let request = card_request(route);
            let error = cloud_card_library_request(&state, &secrets, cache.get(), request).await.unwrap_err();
            assert_eq!(error.code, CloudErrorCode::NetworkError);
            server.join().unwrap();
            assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 1);
            assert_eq!(load_session(&secrets).unwrap().unwrap().account.user_id, 7);
            }
          }
        });
    }

    #[test]
    fn card_library_late_401_uses_frozen_credentials_and_keeps_new_session() {
        rt().block_on(async {
            for next_owner in [7, 8] {
                // 所有 owned 路由和容量查询的迟到 401 均不能删除新凭据。
                for (route, expected) in [
                    ("data-cards.create", Some(7)),
                    ("data-cards.replace", Some(7)),
                    ("data-cards.metadata", Some(7)),
                    ("data-cards.replace-target.query", Some(7)),
                    ("data-cards.recycle.query", Some(7)),
                    ("data-cards.recycle-detail.query", Some(7)),
                    ("data-cards.delete-preview.query", Some(7)),
                    ("data-cards.soft-delete", Some(7)),
                    ("data-cards.purge-active", Some(7)),
                    ("data-cards.purge-recycle", Some(7)),
                    ("data-cards.restore", Some(7)),
                    ("user-capacity.query", Some(7)),
                ] {
                    let server = spawn_mock_server();
                    let state = CloudState::with_origin(&server.origin);
                    let secrets = MemorySecrets::new();
                    let cache = TestCache::new("late-card-401");
                    store_session(&secrets, &stored_test_session()).unwrap();
                    *server.card_response_override.lock().unwrap() =
                        Some((401, r#"{"success":false}"#.into()));
                    let (release, wait) = std::sync::mpsc::channel();
                    *server.card_reply_gate.lock().unwrap() = Some(wait);
                    let change_account = async {
                        tokio::time::timeout(Duration::from_secs(3), async {
                            while server.last_card_request.lock().unwrap().is_none() {
                                tokio::time::sleep(Duration::from_millis(5)).await;
                            }
                        })
                        .await
                        .expect("request in flight");
                        let mut next = stored_test_session();
                        next.account.user_id = next_owner;
                        next.cookie = "better-auth.session_token=account-B".into();
                        store_login_session(&state, &secrets, &next).unwrap();
                        release.send(()).unwrap();
                    };
                    let mut request = card_request(route);
                    request.expected_user_id = expected;
                    let (response, ()) = tokio::join!(
                        cloud_card_library_request(&state, &secrets, cache.get(), request),
                        change_account
                    );
                    assert_eq!(response.unwrap().status, 401);
                    let current = load_session(&secrets).unwrap().unwrap();
                    assert_eq!(current.account.user_id, next_owner);
                    assert_eq!(current.cookie, "better-auth.session_token=account-B");
                    let (_, head, _) = server.last_card_request.lock().unwrap().clone().unwrap();
                    assert!(head.contains("better-auth.session_token=native.tok"));
                    assert!(!head.contains("account-B"));
                    assert_eq!(
                        server
                            .card_request_count
                            .load(std::sync::atomic::Ordering::SeqCst),
                        1
                    );
                }
            }
        });
    }

    #[test]
    fn card_library_rejects_unknown_route_and_get_body() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("unknown-route");
            store_session(&secrets, &stored_test_session()).unwrap();

            let error = cloud_card_library_request(
                &state,
                &secrets,
                cache.get(),
                card_request("arbitrary-internal-route"),
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);
            assert!(server.last_card_request.lock().unwrap().is_none());

            // GET 路由携带 body 被拒：方法语义由路由表独占，renderer 不能扩展。
            let error = cloud_card_library_request(
                &state,
                &secrets,
                cache.get(),
                CloudRouteRequest {
                    expected_user_id: None,
                    route_id: "public-data-cards.query".to_string(),
                    query: None,
                    body: Some(serde_json::json!({"x": 1})),
                },
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);
            assert!(server.last_card_request.lock().unwrap().is_none());
        });
    }

    #[test]
    fn card_library_random_public_route_rejects_extra_inputs_before_network() {
        rt().block_on(async {
            let fixture = owned_fixture();
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("random-invalid-inputs");
            for wire in fixture["cardLibrary"]["randomPublicRequests"]["invalid"]
                .as_array()
                .unwrap()
            {
                let Ok(request) = serde_json::from_value::<CloudRouteRequest>(wire.clone()) else {
                    continue;
                };
                let error = cloud_card_library_request(&state, &secrets, cache.get(), request)
                    .await
                    .unwrap_err();
                assert_eq!(error.code, CloudErrorCode::InvalidRequest, "{wire}");
            }
            assert_eq!(server.card_request_count.load(Ordering::SeqCst), 0);
        });
    }

    #[test]
    fn card_library_random_public_fixed_route_is_anonymous_bounded_and_never_cached() {
        rt().block_on(async {
            let fixture = owned_fixture();
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("random-public-source");
            cache.enable_capture();
            let wire = &fixture["cardLibrary"]["randomPublicRequests"]["valid"][0];
            let valid = serde_json::json!({"success":true,"card":{"id":"public-character","type":"character",
                "is_public":1,"review_status":"approved","updated_at":"2026-10-15T00:00:00Z","data":"{}"}});
            *server.card_response_override.lock().unwrap() = Some((200, valid.to_string()));
            *server.card_extra_headers.lock().unwrap() = vec![("Cache-Control".into(), "public, max-age=60".into())];
            for authenticated in [false, true] {
                if authenticated { store_session(&secrets, &stored_test_session()).unwrap(); }
                let response = cloud_card_library_request(&state, &secrets, cache.get(), serde_json::from_value(wire.clone()).unwrap()).await.unwrap();
                assert_eq!(response.body, valid);
                assert!(response.cache.is_none());
                assert_eq!(cache.get().stats().unwrap().summary_count, 0);
                let (target, head, body) = server.last_card_request.lock().unwrap().clone().unwrap();
                assert_eq!(target, "/api/random-public-card?type=character");
                assert!(head.starts_with("GET "));
                assert_eq!(head.to_ascii_lowercase().contains("\r\ncookie:"), authenticated);
                assert!(body.is_none());
            }
            for status in [404, 429, 503] {
                *server.card_response_override.lock().unwrap() = Some((status, serde_json::json!({"success":false}).to_string()));
                let response = cloud_card_library_request(&state, &secrets, cache.get(), serde_json::from_value(wire.clone()).unwrap()).await.unwrap();
                assert_eq!(response.status, status);
                assert!(response.cache.is_none());
            }
            for (key, value) in [("id", serde_json::json!("")), ("type", serde_json::json!("scenario")),
                ("review_status", serde_json::json!("pending")), ("is_public", serde_json::json!(0)),
                ("updated_at", serde_json::Value::Null), ("deleted_at", serde_json::json!("deleted"))] {
                let mut body = valid.clone(); body["card"][key] = value;
                *server.card_response_override.lock().unwrap() = Some((200, body.to_string()));
                let error = cloud_card_library_request(&state, &secrets, cache.get(), serde_json::from_value(wire.clone()).unwrap()).await.unwrap_err();
                assert_eq!(error.code, CloudErrorCode::InvalidResponse, "{key}");
            }
            *server.card_response_override.lock().unwrap() = Some((200, serde_json::json!({"padding":"x".repeat(CARD_LIBRARY_RESPONSE_MAX_BYTES)}).to_string()));
            let error = cloud_card_library_request(&state, &secrets, cache.get(), serde_json::from_value(wire.clone()).unwrap()).await.unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidResponse);
        });
    }

    #[test]
    fn card_library_required_route_without_session_fails_closed() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();

            let cache = TestCache::new("required-no-session");
            let error = cloud_card_library_request(
                &state,
                &secrets,
                cache.get(),
                card_request("data-cards.query"),
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::NotAuthenticated);
            // fail-closed 不能产生网络请求。
            assert!(server.last_card_request.lock().unwrap().is_none());
        });
    }

    #[test]
    fn card_library_public_list_and_detail_skip_session_storage() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("public-list-detail-anonymous");
            store_session(&secrets, &stored_test_session()).unwrap();
            let reads_before = secrets.resolves.load(Ordering::SeqCst);
            let mut fenced = card_request("public-data-cards.query");
            fenced.expected_user_id = Some(7);
            assert_eq!(
                cloud_card_library_request(&state, &secrets, cache.get(), fenced)
                    .await
                    .unwrap_err()
                    .code,
                CloudErrorCode::InvalidRequest
            );
            assert_eq!(server.card_request_count.load(Ordering::SeqCst), 0);

            for (query, target, fail_reads) in [
                (
                    BTreeMap::from([
                        ("type".to_string(), "character".to_string()),
                        ("limit".to_string(), "12".to_string()),
                        ("view".to_string(), "summary".to_string()),
                    ]),
                    "/api/public-data-cards?limit=12&type=character&view=summary",
                    false,
                ),
                (
                    BTreeMap::from([("id".to_string(), "public-character".to_string())]),
                    "/api/public-data-cards?id=public-character",
                    true,
                ),
            ] {
                secrets.fail_reads.store(fail_reads, Ordering::SeqCst);
                let mut request = card_request("public-data-cards.query");
                request.query = Some(query);
                let response = cloud_card_library_request(&state, &secrets, cache.get(), request)
                    .await
                    .expect("public reads must be independent of account storage");
                assert_eq!(response.status, 200);
                assert_eq!(response.body["success"], serde_json::json!(true));
                let (actual_target, head, _) =
                    server.last_card_request.lock().unwrap().clone().unwrap();
                assert_eq!(actual_target, target);
                assert!(!head.to_ascii_lowercase().contains("\r\ncookie:"));
            }
            assert_eq!(secrets.resolves.load(Ordering::SeqCst), reads_before);
            server.shutdown.cancel();
        });
    }

    #[test]
    fn card_library_required_write_attaches_session_and_body() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("required-write-session");
            store_session(&secrets, &stored_test_session()).unwrap();
            let response = cloud_card_library_request(
                &state,
                &secrets,
                cache.get(),
                CloudRouteRequest {
                    expected_user_id: Some(7),
                    route_id: "data-cards.create".to_string(),
                    query: None,
                    body: Some(serde_json::json!({
                        "type": "character", "name": "n", "description": "", "data": {}, "isPublic": 0,
                    })),
                },
            )
            .await
            .unwrap();
            assert_eq!(response.status, 201);
            let (_, head, body) = server.last_card_request.lock().unwrap().clone().unwrap();
            assert!(
                head.to_ascii_lowercase().contains("cookie: better-auth.session_token=native.tok"),
                "已登录请求必须附带会话 cookie：{head}"
            );
            assert_eq!(body.unwrap()["name"], serde_json::json!("n"));
            server.shutdown.cancel();
        });
    }

    #[test]
    fn card_library_required_401_clears_stored_session() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            store_session(&secrets, &stored_test_session()).unwrap();

            let cache = TestCache::new("required-401");
            *server.card_response_override.lock().unwrap() =
                Some((401, r#"{"success":false,"error":"未登录"}"#.to_string()));
            let response = cloud_card_library_request(
                &state,
                &secrets,
                cache.get(),
                card_request("favorites.query"),
            )
            .await
            .expect("401 是业务响应而不是传输失败");
            assert_eq!(response.status, 401);
            // 服务端明确否认会话 → 本地凭据清除（与 cloud_auth_status 同语义）。
            assert!(load_session(&secrets).unwrap().is_none());
        });
    }

    #[test]
    fn card_library_bounds_query_and_body() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("bounds");
            store_session(&secrets, &stored_test_session()).unwrap();

            // 超长 query value 拒绝。
            let mut request = card_request("data-cards.query");
            request.query = Some(std::collections::BTreeMap::from([(
                "search".to_string(),
                "x".repeat(CLOUD_ROUTE_QUERY_VALUE_MAX + 1),
            )]));
            let error = cloud_card_library_request(&state, &secrets, cache.get(), request)
                .await
                .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);

            // 1 MiB 产品上限内的正文连同 JSON 包装必须放行——服务端是唯一权威裁决者
            //（D5.0e-r1：native transport cap 对齐 1MiB 产品限制 + 包装余量）。
            *server.card_response_override.lock().unwrap() = Some((
                201,
                r#"{"success":true,"id":"new-card","ownerUserId":7,"accountFenceVersion":1}"#
                    .to_string(),
            ));
            let response = cloud_card_library_request(
                &state,
                &secrets,
                cache.get(),
                CloudRouteRequest {
                    expected_user_id: Some(7),
                    route_id: "data-cards.create".to_string(),
                    query: None,
                    body: Some(serde_json::json!({
                        "type": "character", "name": "n", "description": "",
                        "data": "x".repeat(1024 * 1024), "isPublic": 0,
                    })),
                },
            )
            .await
            .expect("1MiB 正文加 JSON 包装必须能透传到服务端");
            assert_eq!(response.status, 201);
            assert!(server.last_card_request.lock().unwrap().is_some());

            // 超限 body 拒绝。
            *server.card_response_override.lock().unwrap() = None;
            *server.last_card_request.lock().unwrap() = None;
            let error = cloud_card_library_request(
                &state,
                &secrets,
                cache.get(),
                CloudRouteRequest {
                    expected_user_id: Some(7),
                    route_id: "data-cards.create".to_string(),
                    query: None,
                    body: Some(serde_json::json!({
                        "data": "x".repeat(CARD_LIBRARY_BODY_MAX_BYTES),
                    })),
                },
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);
            assert!(server.last_card_request.lock().unwrap().is_none());
        });
    }

    #[test]
    fn card_library_rejects_oversize_response() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();

            let cache = TestCache::new("oversize-response");
            *server.card_response_override.lock().unwrap() =
                Some((200, "x".repeat(CARD_LIBRARY_RESPONSE_MAX_BYTES + 8)));
            let error = cloud_card_library_request(
                &state,
                &secrets,
                cache.get(),
                card_request("public-data-cards.query"),
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidResponse);
        });
    }

    /* ── K1 公开持久缓存观察钩（D5.1-K1） ──────────────────────────────── */

    #[test]
    fn public_route_captures_response_and_reports_outcome() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("observe-capture");
            cache.enable_capture();
            // 服务端明确允许公开存储。
            *server.card_extra_headers.lock().unwrap() = vec![(
                "Cache-Control".to_string(),
                "public, max-age=15".to_string(),
            )];
            *server.card_response_override.lock().unwrap() = Some((
                200,
                serde_json::json!({
                    "success": true,
                    "cards": [{
                        "id": "card-a", "user_id": 1, "type": "character",
                        "name": "Alpha", "description": "d", "is_public": 1,
                        "review_status": "approved",
                        "created_at": "2026-10-01T00:00:00Z",
                        "updated_at": "2026-10-02T00:00:00Z",
                        "usage_count": 0, "like_count": 0, "favorite_count": 0,
                        "is_recommended": 0, "username": "author",
                        "favorited_at": null
                    }],
                    "total": 1, "nextOffset": null
                })
                .to_string(),
            ));

            let mut request = card_request("public-data-cards.query");
            request.query = Some(std::collections::BTreeMap::from([(
                "view".to_string(),
                "summary".to_string(),
            )]));
            let response = cloud_card_library_request(&state, &secrets, cache.get(), request)
                .await
                .expect("public query must succeed");
            assert_eq!(response.status, 200);
            let report = response.cache.expect("公开路由必须携带 cache 报告");
            assert_eq!(
                report.outcome,
                crate::public_cache::CacheOutcomeKind::Captured
            );
            assert_eq!(report.captured, 1);
            let stats = cache.get().stats().expect("stats");
            assert_eq!(stats.summary_count, 1);
        });
    }

    #[test]
    fn private_route_response_carries_no_cache_report() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("observe-private");
            store_session(&secrets, &stored_test_session()).unwrap();
            *server.card_response_override.lock().unwrap() =
                Some((200, r#"{"success":true,"cards":[]}"#.to_string()));

            let response = cloud_card_library_request(
                &state,
                &secrets,
                cache.get(),
                card_request("data-cards.query"),
            )
            .await
            .expect("private query must succeed");
            assert!(response.cache.is_none(), "私有路由绝不靠近公开缓存报告");
        });
    }

    #[test]
    fn public_404_withdraws_and_reports() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("observe-withdraw");
            // 仅凭 404 + success:false 不是撤回证据——可能是路由/版本错误；
            // 必须带服务端登记的业务错误码（DESK-CACHE-006）。
            *server.card_response_override.lock().unwrap() = Some((
                404,
                r#"{"success":false,"code":"PUBLIC_DATA_CARD_NOT_FOUND"}"#.to_string(),
            ));

            let mut request = card_request("public-data-cards.query");
            request.query = Some(std::collections::BTreeMap::from([(
                "id".to_string(),
                "card-gone".to_string(),
            )]));
            let response = cloud_card_library_request(&state, &secrets, cache.get(), request)
                .await
                .expect("404 是业务响应而不是传输失败");
            assert_eq!(response.status, 404);
            let report = response.cache.expect("公开路由必须携带 cache 报告");
            assert_eq!(
                report.outcome,
                crate::public_cache::CacheOutcomeKind::Withdrawn
            );

            // 无稳定错误码的 404：不得撤回，只如实报告 ignored。
            *server.card_response_override.lock().unwrap() =
                Some((404, r#"{"success":false}"#.to_string()));
            let mut request = card_request("public-data-cards.query");
            request.query = Some(std::collections::BTreeMap::from([(
                "id".to_string(),
                "card-gone".to_string(),
            )]));
            let response = cloud_card_library_request(&state, &secrets, cache.get(), request)
                .await
                .expect("generic 404 也是业务响应");
            let report = response.cache.expect("公开路由必须携带 cache 报告");
            assert_eq!(
                report.outcome,
                crate::public_cache::CacheOutcomeKind::Ignored
            );
        });
    }

    /// RFC 9111 允许同名 `Cache-Control` 字段多次出现：两个字段值必须合并
    /// 判定——`public` 与 `no-store` 分处两个头时值更严的拒绝语义胜出。
    #[test]
    fn public_route_merges_repeated_cache_control_headers() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            let cache = TestCache::new("observe-cc-merge");
            cache.enable_capture();
            *server.card_response_override.lock().unwrap() = Some((
                200,
                serde_json::json!({
                    "success": true,
                    "cards": [{
                        "id": "card-a", "user_id": 1, "type": "character",
                        "name": "Alpha", "description": "d", "is_public": 1,
                        "review_status": "approved",
                        "created_at": "2026-10-01T00:00:00Z",
                        "updated_at": "2026-10-02T00:00:00Z",
                        "usage_count": 0, "like_count": 0, "favorite_count": 0,
                        "is_recommended": 0, "username": "author"
                    }],
                    "total": 1, "nextOffset": null
                })
                .to_string(),
            ));

            let summary_request = || {
                let mut request = card_request("public-data-cards.query");
                request.query = Some(std::collections::BTreeMap::from([(
                    "view".to_string(),
                    "summary".to_string(),
                )]));
                request
            };

            // `public` 与 `max-age` 分处两个头：合并后仍是合法存储许可。
            *server.card_extra_headers.lock().unwrap() = vec![
                ("Cache-Control".to_string(), "public".to_string()),
                ("Cache-Control".to_string(), "max-age=15".to_string()),
            ];
            let response =
                cloud_card_library_request(&state, &secrets, cache.get(), summary_request())
                    .await
                    .expect("query must succeed");
            assert_eq!(
                response.cache.expect("cache report").outcome,
                crate::public_cache::CacheOutcomeKind::Captured
            );
            assert_eq!(
                cache.get().stats().expect("stats").entry_count,
                1,
                "合并后许可成立必须落盘"
            );

            // `public` 与 `no-store` 分处两个头：任何一个值里的禁止指令
            // 都否决整份响应的存储许可。
            cache.get().clear().expect("clear");
            *server.card_extra_headers.lock().unwrap() = vec![
                ("Cache-Control".to_string(), "public".to_string()),
                ("Cache-Control".to_string(), "no-store".to_string()),
            ];
            let response =
                cloud_card_library_request(&state, &secrets, cache.get(), summary_request())
                    .await
                    .expect("query must succeed");
            assert_eq!(
                response.cache.expect("cache report").outcome,
                crate::public_cache::CacheOutcomeKind::Ignored
            );
            assert_eq!(
                cache.get().stats().expect("stats").entry_count,
                0,
                "任一字段值含 no-store 即不得落盘"
            );
        });
    }

    /* ── 消息中心固定路由通路（D5.1d-1） ───────────────────────────────── */

    #[test]
    fn messages_rejects_unknown_route_and_get_body() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            store_session(&secrets, &stored_test_session()).unwrap();

            // 卡库路由 id 在消息通道同样非法：两条命令各自查自己的表。
            for route_id in ["arbitrary-internal-route", "data-cards.query"] {
                let error = cloud_messages_request(&state, &secrets, card_request(route_id))
                    .await
                    .unwrap_err();
                assert_eq!(error.code, CloudErrorCode::InvalidRequest, "{route_id}");
            }
            assert!(server.last_card_request.lock().unwrap().is_none());

            let error = cloud_messages_request(
                &state,
                &secrets,
                CloudRouteRequest {
                    expected_user_id: None,
                    route_id: "messages.list".to_string(),
                    query: None,
                    body: Some(serde_json::json!({"x": 1})),
                },
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);
            assert!(server.last_card_request.lock().unwrap().is_none());
        });
    }

    #[test]
    fn messages_required_routes_without_session_fail_closed() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();

            // summary/read/read-all 都是 Required：无本地凭据不产生网络请求。
            for route_id in ["messages.summary", "messages.read", "messages.read-all"] {
                let error = cloud_messages_request(&state, &secrets, card_request(route_id))
                    .await
                    .unwrap_err();
                assert_eq!(error.code, CloudErrorCode::NotAuthenticated, "{route_id}");
            }
            assert!(server.last_card_request.lock().unwrap().is_none());
        });
    }

    #[test]
    fn messages_list_works_anonymously_and_attaches_session() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();

            // Optional：未登录匿名可读全站消息，不带 Cookie；query 原样透传。
            let mut request = card_request("messages.list");
            request.query = Some(std::collections::BTreeMap::from([
                ("filter".to_string(), "site".to_string()),
                ("limit".to_string(), "20".to_string()),
            ]));
            let response = cloud_messages_request(&state, &secrets, request)
                .await
                .expect("anonymous list must succeed");
            assert_eq!(response.status, 200);
            let (target, head, _) = server.last_card_request.lock().unwrap().clone().unwrap();
            assert!(target.contains("filter=site"), "query 必须透传：{target}");
            assert!(
                !head.to_ascii_lowercase().contains("\r\ncookie:"),
                "无会话时不得携带 Cookie：{head}"
            );

            // 有会话：Required 的已读写操作附带 Cookie + body 原样送达。
            store_session(&secrets, &stored_test_session()).unwrap();
            let response = cloud_messages_request(
                &state,
                &secrets,
                CloudRouteRequest {
                    expected_user_id: None,
                    route_id: "messages.read".to_string(),
                    query: None,
                    body: Some(serde_json::json!({"ids": ["user:12"]})),
                },
            )
            .await
            .unwrap();
            assert_eq!(response.status, 200);
            let (_, head, body) = server.last_card_request.lock().unwrap().clone().unwrap();
            assert!(
                head.to_ascii_lowercase()
                    .contains("cookie: better-auth.session_token=native.tok"),
                "已登录请求必须附带会话 cookie：{head}"
            );
            assert_eq!(body.unwrap()["ids"], serde_json::json!(["user:12"]),);
        });
    }

    #[test]
    fn messages_required_401_clears_stored_session() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            store_session(&secrets, &stored_test_session()).unwrap();

            *server.card_response_override.lock().unwrap() =
                Some((401, r#"{"error":"未登录"}"#.to_string()));
            let response =
                cloud_messages_request(&state, &secrets, card_request("messages.summary"))
                    .await
                    .expect("401 是业务响应而不是传输失败");
            assert_eq!(response.status, 401);
            assert!(load_session(&secrets).unwrap().is_none());
        });
    }

    #[test]
    fn messages_bounds_body() {
        rt().block_on(async {
            let server = spawn_mock_server();
            let state = CloudState::with_origin(&server.origin);
            let secrets = MemorySecrets::new();
            store_session(&secrets, &stored_test_session()).unwrap();

            // `messages.read` 的 ids 数组有传输上限：超限不发出网络请求。
            let error = cloud_messages_request(
                &state,
                &secrets,
                CloudRouteRequest {
                    expected_user_id: None,
                    route_id: "messages.read".to_string(),
                    query: None,
                    body: Some(serde_json::json!({
                        "ids": vec!["user:1"; 30000],
                    })),
                },
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, CloudErrorCode::InvalidRequest);
            assert!(server.last_card_request.lock().unwrap().is_none());
        });
    }
    include!("cloud_profile_avatar_tests.rs");
    include!("cloud_session_cleanup_tests.rs");
    include!("cloud_session_status_tests.rs");

    mod online_diagnostics_tests {
        use super::*;
        include!("cloud/online_diagnostics_tests.rs");
    }
}

#[cfg(test)]
#[path = "cloud/session_credentials_tests.rs"]
mod session_credentials_tests;
