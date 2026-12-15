//! The settings the panel may change at runtime.
//!
//! Each one exists in three layers — the environment default, an optional
//! saved override, and the value in force — and the screen shows all three,
//! because "why is the quota 5 GB when the compose file says 20" is otherwise
//! an unanswerable question.

use super::AdminSession;
use crate::client_ip;
use crate::error::{ApiError, ApiResult};
use crate::events::Event;
use crate::launcher::{self, Policy, Version};
use crate::settings as store;
use crate::state::{AppState, RuntimeSettings};
use axum::extract::{ConnectInfo, State};
use axum::http::HeaderMap;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::net::SocketAddr;

pub fn router() -> Router<AppState> {
    Router::new().route(
        "/admin/api/settings",
        get(get_settings)
            .put(update_settings)
            .delete(reset_settings),
    )
}

/// What this server makes of the request it is answering right now.
///
/// "Every sign-in is logged from the same address" is a proxy question, and
/// the only way to answer it is to compare what arrived with what was
/// believed — so the screen shows both, for the request that drew it.
fn proxy_report(state: &AppState, headers: &HeaderMap, peer: SocketAddr) -> Value {
    let resolved = client_ip::resolve(&state.config, headers, Some(peer));
    let observed = client_ip::observed_headers(headers);

    json!({
        "clientIp": resolved.ip,
        "source": resolved.source,
        "peer": peer.ip().to_string(),
        "trustProxyHeaders": state.config.trust_proxy_headers,
        "header": state.config.client_ip_header,
        "hops": state.config.trusted_proxy_hops,
        "observed": observed.iter().map(|(name, value)| json!({
            "name": name,
            "value": value,
        })).collect::<Vec<_>>(),
        /* The one combination that silently produces wrong addresses: a proxy
           is plainly in front, and the server was never told to believe it. */
        "ignoringHeaders": !state.config.trust_proxy_headers && !observed.is_empty(),
    })
}

async fn payload(
    state: &AppState,
    headers: &HeaderMap,
    peer: SocketAddr,
) -> ApiResult<Json<Value>> {
    let current = state.settings.read().await.clone();
    let defaults = RuntimeSettings::from_config(&state.config);

    let overrides: Vec<(String, String, String)> =
        sqlx::query_as("SELECT key, value, updated_at FROM server_settings")
            .fetch_all(&state.pool)
            .await?;

    Ok(Json(json!({
        "current": {
            "maxBytesPerUser": current.max_bytes_per_user,
            "backupsPerGameLimit": current.backups_per_game_limit,
            "autoDeleteSaves": current.auto_delete_saves,
            "allowedUsers": current.allowed_users,
            "launcherMinimum": current.launcher.minimum.to_string(),
            "launcherMinimumSet": current.launcher.minimum_set,
            "launcherRecommended": current.launcher.recommended.map(|v| v.to_string()),
            "launcherAllowBelowFloor": current.launcher.allow_below_floor,
        },
        "defaults": {
            "maxBytesPerUser": defaults.max_bytes_per_user,
            "backupsPerGameLimit": defaults.backups_per_game_limit,
            "autoDeleteSaves": defaults.auto_delete_saves,
            "allowedUsers": defaults.allowed_users,
            "launcherMinimum": defaults.launcher.minimum.to_string(),
            "launcherMinimumSet": defaults.launcher.minimum_set,
            "launcherRecommended": defaults.launcher.recommended.map(|v| v.to_string()),
            "launcherAllowBelowFloor": defaults.launcher.allow_below_floor,
        },
        "launcher": {
            "floor": launcher::FLOOR.to_string(),
            "floorOverridden": current.launcher.floor_overridden(),
            /* The environment alone already sits below the floor: Reset
               won't clear that, only a restart without the variables. */
            "floorOverriddenByEnvironment": defaults.launcher.floor_overridden(),
        },
        "overrides": overrides.iter().map(|(key, value, updated_at)| json!({
            "key": key,
            "value": value,
            "updatedAt": updated_at,
        })).collect::<Vec<_>>(),
        "environment": {
            "publicUrl": state.config.public_url,
            "officialApiUrl": state.config.official_api_url,
            "dataDir": state.config.data_dir.display().to_string(),
            "bind": state.config.bind,
        },
        "proxy": proxy_report(state, headers, peer),
    })))
}

async fn get_settings(
    State(state): State<AppState>,
    _admin: AdminSession,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    payload(&state, &headers, peer).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateRequest {
    max_bytes_per_user: Option<u64>,
    backups_per_game_limit: Option<u32>,
    auto_delete_saves: Option<bool>,
    allowed_users: Option<Vec<String>>,
    /// Empty means "no minimum": the floor in `/capabilities`, and `/health`
    /// never warns.
    launcher_minimum: Option<String>,
    /// Empty clears it.
    launcher_recommended: Option<String>,
    launcher_allow_below_floor: Option<bool>,
}

fn parse_version(field: &str, raw: &str) -> ApiResult<Version> {
    Version::parse(raw).ok_or_else(|| {
        ApiError::bad_request(format!(
            "{field} must be a version like 5.0.3, not {:?}",
            raw.trim()
        ))
    })
}

/// The launcher policy the request asks for, on top of the one in force, or
/// why it can't be saved. Checked before anything is written, so a refused
/// minimum leaves every other field as it was too.
fn requested_policy(current: Policy, request: &UpdateRequest) -> ApiResult<Option<Policy>> {
    if request.launcher_minimum.is_none()
        && request.launcher_recommended.is_none()
        && request.launcher_allow_below_floor.is_none()
    {
        return Ok(None);
    }

    let mut next = current;
    if let Some(raw) = &request.launcher_minimum {
        if raw.trim().is_empty() {
            next.minimum = launcher::FLOOR;
            next.minimum_set = false;
        } else {
            next.minimum = parse_version("The minimum launcher", raw)?;
            next.minimum_set = true;
        }
    }
    if let Some(raw) = &request.launcher_recommended {
        next.recommended = if raw.trim().is_empty() {
            None
        } else {
            Some(parse_version("The recommended launcher", raw)?)
        };
    }
    if let Some(allow) = request.launcher_allow_below_floor {
        next.allow_below_floor = allow;
    }

    next.validate().map_err(ApiError::bad_request)?;
    Ok(Some(next))
}

/// Records the floor override being switched on, moved or switched off, so
/// the history and webhooks see it. Unrelated saves record nothing.
async fn record_floor_change(state: &AppState, before: Policy, after: Policy) {
    if after.floor_overridden() && (!before.floor_overridden() || before.minimum != after.minimum) {
        crate::events::record(
            state,
            Event::admin(
                "admin.launcher.floor_overridden",
                format!(
                    "Launcher floor overridden: minimum {} is below the safe {}",
                    after.minimum,
                    launcher::FLOOR
                ),
            )
            .description(format!(
                "Launchers from {} up to {} are no longer told to update, but this server \
                 does not serve them correctly: they may fail silently (cloud saves, download \
                 sources and other features).",
                after.minimum,
                launcher::FLOOR
            ))
            .detail(json!({
                "minimum": after.minimum.to_string(),
                "floor": launcher::FLOOR.to_string(),
                "previousMinimum": before.minimum.to_string(),
            }))
            .warning(),
        )
        .await;
    } else if before.floor_overridden() && !after.floor_overridden() {
        crate::events::record(
            state,
            Event::admin(
                "admin.launcher.floor_restored",
                format!(
                    "Launcher floor restored: minimum {} (floor {})",
                    after.minimum,
                    launcher::FLOOR
                ),
            )
            .detail(json!({
                "minimum": after.minimum.to_string(),
                "floor": launcher::FLOOR.to_string(),
                "previousMinimum": before.minimum.to_string(),
            })),
        )
        .await;
    }
}

/// PUT /admin/api/settings — persists the provided fields as overrides of the
/// environment defaults and applies them immediately.
async fn update_settings(
    State(state): State<AppState>,
    _admin: AdminSession,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(request): Json<UpdateRequest>,
) -> ApiResult<Json<Value>> {
    let before = state.settings.read().await.launcher;
    let launcher_policy = requested_policy(before, &request)?;

    if let Some(limit) = request.backups_per_game_limit {
        if limit == 0 {
            return Err(ApiError::bad_request("backups per game must be at least 1"));
        }
    }

    if let Some(max_bytes) = request.max_bytes_per_user {
        store::set(
            &state.pool,
            store::MAX_BYTES_PER_USER,
            &max_bytes.to_string(),
        )
        .await?;
    }

    if let Some(limit) = request.backups_per_game_limit {
        store::set(
            &state.pool,
            store::BACKUPS_PER_GAME_LIMIT,
            &limit.to_string(),
        )
        .await?;
    }

    if let Some(auto_delete) = request.auto_delete_saves {
        store::set(
            &state.pool,
            store::AUTO_DELETE_SAVES,
            if auto_delete { "true" } else { "false" },
        )
        .await?;
    }

    if let Some(users) = request.allowed_users {
        let normalized = store::parse_allowed_users(&users.join(","));
        store::set(&state.pool, store::ALLOWED_USERS, &normalized.join(",")).await?;
    }

    /* The whole policy was checked above; only what it changes is stored, so
    a save of an unrelated field (the form sends everything) doesn't pin the
    environment's launcher values, its floor override included, as panel
    overrides. A key left alone keeps its layer, which is what was checked. */
    if let Some(policy) = launcher_policy {
        if request.launcher_minimum.is_some()
            && (policy.minimum, policy.minimum_set) != (before.minimum, before.minimum_set)
        {
            let value = if policy.minimum_set {
                policy.minimum.to_string()
            } else {
                String::new()
            };
            store::set(&state.pool, store::LAUNCHER_MINIMUM, &value).await?;
        }
        if request.launcher_recommended.is_some() && policy.recommended != before.recommended {
            store::set(
                &state.pool,
                store::LAUNCHER_RECOMMENDED,
                &policy
                    .recommended
                    .map(|v| v.to_string())
                    .unwrap_or_default(),
            )
            .await?;
        }
        if request.launcher_allow_below_floor.is_some()
            && policy.allow_below_floor != before.allow_below_floor
        {
            store::set(
                &state.pool,
                store::LAUNCHER_ALLOW_BELOW_FLOOR,
                if policy.allow_below_floor {
                    "true"
                } else {
                    "false"
                },
            )
            .await?;
        }
    }

    reload(&state).await;

    let current = state.settings.read().await.clone();
    crate::events::record(
        &state,
        Event::admin("admin.settings.updated", "Settings changed").detail(json!({
            "maxBytesPerUser": current.max_bytes_per_user,
            "backupsPerGameLimit": current.backups_per_game_limit,
            "autoDeleteSaves": current.auto_delete_saves,
            "allowedUsers": current.allowed_users,
            "launcherMinimum": current.launcher.minimum.to_string(),
            "launcherRecommended": current.launcher.recommended.map(|v| v.to_string()),
            "launcherAllowBelowFloor": current.launcher.allow_below_floor,
        })),
    )
    .await;

    record_floor_change(&state, before, current.launcher).await;

    payload(&state, &headers, peer).await
}

/// DELETE /admin/api/settings — clears every override, back to env values.
async fn reset_settings(
    State(state): State<AppState>,
    _admin: AdminSession,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let before = state.settings.read().await.launcher;

    store::clear(&state.pool).await?;
    reload(&state).await;

    crate::events::record(
        &state,
        Event::admin(
            "admin.settings.reset",
            "Settings reset to the environment values",
        ),
    )
    .await;

    let after = state.settings.read().await.launcher;
    record_floor_change(&state, before, after).await;

    payload(&state, &headers, peer).await
}

async fn reload(state: &AppState) {
    let reloaded = store::load(&state.pool, &state.config).await;
    *state.settings.write().await = reloaded;
}
