//! 角色历练只经固定 Hono 业务接口生成，既不转发 Web Cookie，也不接收任意 Prompt。
use super::*;
use serde_json::{json, Value};

#[cfg(not(test))]
fn origin(_: &CloudState) -> &str {
    "https://homura.colanns.me"
}

#[cfg(test)]
fn origin(state: &CloudState) -> &str {
    &state.origin
}

/// 与 RpgBlueprintRequestSchema 一致。必须先于本机凭据、会话和兼容性探测。
pub(super) fn build_body(request: &CloudHostedGenerateRequest) -> Result<Value, CloudError> {
    let invalid = || invalid_request("成长方案仅接受当前请求标识与所选角色的名字、设定摘录");
    let body = request.body.as_object().ok_or_else(invalid)?;
    if body.len() != 2
        || request.request_id.len() != 36
        || uuid::Uuid::parse_str(&request.request_id).is_err()
        || body.get("requestId").and_then(Value::as_str) != Some(&request.request_id)
    {
        return Err(invalid());
    }
    let source = body
        .get("source")
        .and_then(Value::as_object)
        .filter(|source| source.len() == 2)
        .ok_or_else(invalid)?;
    let field = |name: &str, limit: usize| {
        source
            .get(name)
            .and_then(Value::as_str)
            .map(trim_ecmascript)
            .filter(|value| !value.is_empty() && value.encode_utf16().count() <= limit)
            .ok_or_else(invalid)
    };
    Ok(json!({
        "requestId": request.request_id,
        "source": { "name": field("name", 60)?, "text": field("text", 6000)? }
    }))
}

/// 只探测本次实际使用的 Hono 服务，GET 不带账号或模型凭据。
pub(super) async fn probe(state: &CloudState) -> Result<HostedCompatibility, CloudError> {
    let result = state
        .http
        .get(format!("{}{DR_READINESS_PATH}", origin(state)))
        .timeout(SHORT_REQUEST_TIMEOUT)
        .send()
        .await;
    match result {
        Ok(response) if response.status().is_success() => read_hosted_compatibility(response)
            .await
            .map_err(|_| CloudError::invalid_response("成长方案服务探测")),
        _ => Ok(HostedCompatibility::Unreachable),
    }
}

pub(super) fn load_account(secrets: &dyn SecretStore) -> Result<Option<StoredSession>, CloudError> {
    // 已有记录损坏时不能静默改为匿名，也不清除用户凭据。
    secrets
        .resolve(ACCOUNT_SESSION_REF)
        .map_err(|_| CloudError::new(CloudErrorCode::StorageUnavailable, "账号凭据存储不可用"))?
        .map(|raw| {
            serde_json::from_str(&raw).map_err(|_| invalid_request("请先重新登录或退出账号"))
        })
        .transpose()
}

pub(super) async fn generation_request(
    state: &CloudState,
    secrets: &dyn SecretStore,
    session: Option<&StoredSession>,
    epoch: u64,
) -> Result<reqwest::RequestBuilder, CloudError> {
    let client = cloud_client_builder()
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| invalid_request("无法初始化成长方案服务连接"))?;
    let mut builder = client.post(format!("{}{HOSTED_GENERATE_RPG_PATH}", origin(state)));
    if let Some(session) = session {
        let token = arena_activity_token(state, secrets, session.account.user_id)
            .await
            .map_err(|_| {
                invalid_request("无法验证当前账号，成长方案请求尚未发送。请检查登录状态。")
            })?;
        let mut value = reqwest::header::HeaderValue::from_str(&token)
            .map_err(|_| invalid_request("账号凭据无效"))?;
        value.set_sensitive(true);
        builder = builder.header("x-mahoshojo-activity-token", value);
    }
    // 登录、退出或同账号重新登录都需要用户确认新请求。派生活动令牌刷新不改变身份。
    let current = load_account(secrets)?;
    let identity = |account: &StoredSession| (account.account.user_id, account.cookie.clone());
    if epoch != state.account_epoch.load(Ordering::SeqCst)
        || current.as_ref().map(identity) != session.map(identity)
    {
        return Err(invalid_request(
            "准备期间账号已变化，成长方案请求尚未发送。",
        ));
    }
    Ok(builder)
}
