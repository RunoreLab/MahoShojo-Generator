use std::error::Error as _;

use reqwest::header::HeaderMap;
use serde::Serialize;

use super::{
    read_hosted_compatibility, send_hosted_readiness, CloudState, HostedCompatibility,
    StoredSession, ACCOUNT_SESSION_REF,
};
use crate::secret::SecretStore;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudOnlineStatus {
    pub reachable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contract_version: Option<String>,
    pub compatible: Option<bool>,
    diagnostics: CloudOnlineDiagnostics,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CloudOnlineDiagnostics {
    credentials: CredentialCheck,
    network: NetworkCheck,
    #[serde(skip_serializing_if = "Option::is_none")]
    http_status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cf_ray: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "kebab-case")]
enum CredentialCheck {
    Present,
    Absent,
    Invalid,
    Unavailable,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "kebab-case")]
enum NetworkCheck {
    Ok,
    Dns,
    Connection,
    Tls,
    Timeout,
    Http,
    InvalidResponse,
    Transport,
}

fn credential_check(secrets: &dyn SecretStore) -> CredentialCheck {
    match secrets.resolve(ACCOUNT_SESSION_REF) {
        Ok(Some(raw)) if serde_json::from_str::<StoredSession>(&raw).is_ok() => {
            CredentialCheck::Present
        }
        Ok(Some(_)) => CredentialCheck::Invalid,
        Ok(None) => CredentialCheck::Absent,
        Err(_) => CredentialCheck::Unavailable,
    }
}

fn network_failure(error: &reqwest::Error) -> NetworkCheck {
    if error.is_timeout() {
        return NetworkCheck::Timeout;
    }
    if error.is_connect() {
        let mut next_cause = error.source();
        while let Some(cause) = next_cause {
            if cause.is::<rustls::Error>() {
                return NetworkCheck::Tls;
            }
            // hyper-util 标记解析失败的固定前缀，系统错误文本只用于分类。
            let label = cause.to_string();
            if label == "dns error" || label.starts_with("dns error: ") {
                return NetworkCheck::Dns;
            }
            // TLS 握手错误可经过多层 io::Error 包装。逐层取内因保留 Rustls 的错误类型。
            next_cause = match cause
                .downcast_ref::<std::io::Error>()
                .and_then(std::io::Error::get_ref)
            {
                Some(inner) => Some(inner),
                None => cause.source(),
            };
        }
        return NetworkCheck::Connection;
    }
    if error.is_decode() {
        NetworkCheck::InvalidResponse
    } else {
        NetworkCheck::Transport
    }
}

fn read_cf_ray(headers: &HeaderMap) -> Option<String> {
    let value = headers.get("cf-ray")?.to_str().ok()?;
    let (id, colo) = value
        .split_once('-')
        .map_or((value, None), |(id, colo)| (id, Some(colo)));
    (id.len() == 16
        && id.bytes().all(|byte| byte.is_ascii_hexdigit())
        && colo.is_none_or(|code| {
            code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_uppercase())
        }))
    .then(|| value.to_owned())
}

/// 独立探测匿名项目连接和本机账号凭据。探测不修改会话，也不向服务发送凭据。
pub async fn cloud_online_status(
    state: &CloudState,
    secrets: &dyn SecretStore,
) -> CloudOnlineStatus {
    let mut network = NetworkCheck::Ok;
    let mut http_status = None;
    let mut cf_ray = None;
    let compatibility = match send_hosted_readiness(state, None).await {
        Ok(response) => {
            let status = response.status();
            let code = status.as_u16();
            http_status = (100..=599).contains(&code).then_some(code);
            cf_ray = read_cf_ray(response.headers());
            if status.is_success() {
                match read_hosted_compatibility(response).await {
                    Ok(compatibility) => compatibility,
                    Err(error) => {
                        network = network_failure(&error);
                        HostedCompatibility::Unreachable
                    }
                }
            } else {
                network = NetworkCheck::Http;
                HostedCompatibility::Unreachable
            }
        }
        Err(error) => {
            network = network_failure(&error);
            HostedCompatibility::Unreachable
        }
    };

    let (reachable, contract_version, compatible) = match compatibility {
        HostedCompatibility::Unreachable => (false, None, None),
        HostedCompatibility::VersionUnknown => (true, None, None),
        HostedCompatibility::Ready { contract_version } => {
            (true, Some(contract_version), Some(true))
        }
        HostedCompatibility::Incompatible { contract_version } => {
            (true, Some(contract_version), Some(false))
        }
    };
    CloudOnlineStatus {
        reachable,
        contract_version,
        compatible,
        diagnostics: CloudOnlineDiagnostics {
            credentials: credential_check(secrets),
            network,
            http_status,
            cf_ray,
        },
    }
}
