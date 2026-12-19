//! The settings the panel may change at runtime.
//!
//! Each one exists in three layers — the environment default, an optional
//! saved override, and the value in force — and the screen shows all three,
//! because "why is the quota 5 GB when the compose file says 20" is otherwise
//! an unanswerable question.

use super::AdminSession;
use crate::client_ip;
use crate::client_ip::Peer;
use crate::error::{ApiError, ApiResult};
use crate::events::Event;
use crate::launcher::{self, Policy, Version};
use crate::settings as store;
use crate::state::{AppState, RuntimeSettings};
use axum::extract::State;
use axum::http::HeaderMap;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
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
fn proxy_report(state: &AppState, headers: &HeaderMap, peer: Option<SocketAddr>) -> Value {
    let resolved = client_ip::resolve(&state.config, headers, peer);
    let observed = client_ip::observed_headers(headers);

    json!({
        "clientIp": resolved.ip,
        "source": resolved.source,
        "peer": peer.map(|peer| peer.ip().to_string()),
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
    peer: Option<SocketAddr>,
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
            "adminUsers": current.admin_users,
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
            "adminUsers": defaults.admin_users,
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
        /* Who may open the panel from Hydra, with names where this server
           knows the account. The environment's are fixed here. */
        "admins": {
            "environment": admin_refs(state, &current.env_admin_users).await?,
            "panel": admin_refs(state, &current.admin_users).await?,
            "passwordEnabled": !state.config.admin_password.is_empty(),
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

/// Admin ids with the names this server knows them by.
async fn admin_refs(state: &AppState, ids: &[String]) -> ApiResult<Vec<Value>> {
    let mut refs = Vec::with_capacity(ids.len());
    for id in ids {
        let row =
            sqlx::query("SELECT display_name, username, profile_image_url FROM users WHERE id = ?")
                .bind(id)
                .fetch_optional(&state.pool)
                .await?;

        refs.push(json!({
            "id": id,
            "known": row.is_some(),
            "displayName": row.as_ref().map(|row| row.get::<String, _>("display_name")),
            "username": row.as_ref().and_then(|row| row.get::<Option<String>, _>("username")),
            "profileImageUrl": row
                .as_ref()
                .and_then(|row| row.get::<Option<String>, _>("profile_image_url")),
        }));
    }
    Ok(refs)
}

/// The panel's admin list as the operator typed it, as ids.
///
/// Admins are matched by official user id only — a username can be given up
/// and registered again by someone else. So each entry is resolved here,
/// once, while the operator is looking:
///
/// * an id already on either list, or of an account this server knows, is
///   kept as it is;
/// * otherwise a username (case-insensitive, an `@` in front is fine) of an
///   account this server knows becomes that account's id;
/// * anything else is refused: the account has to have used this server once
///   (or be named by id in `HYDRA_ADMIN_USERS`), so a typo can't quietly
///   produce an admin entry that matches nobody — or, later, somebody.
///
/// Ids in `HYDRA_ADMIN_USERS` are dropped: they are admins already.
async fn resolve_admins(
    state: &AppState,
    current: &RuntimeSettings,
    entries: &[String],
) -> ApiResult<Vec<String>> {
    let mut ids: Vec<String> = Vec::new();

    for entry in entries.iter().flat_map(|entry| entry.split(',')) {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }

        let listed = current.is_admin(entry);
        let known_id: Option<String> = sqlx::query_scalar("SELECT id FROM users WHERE id = ?")
            .bind(entry)
            .fetch_optional(&state.pool)
            .await?;

        let id = if listed || known_id.is_some() {
            entry.to_string()
        } else {
            let name = entry.trim_start_matches('@');
            let matches: Vec<String> = sqlx::query_scalar(
                "SELECT id FROM users WHERE username IS NOT NULL AND lower(username) = lower(?)",
            )
            .bind(name)
            .fetch_all(&state.pool)
            .await?;

            match matches.as_slice() {
                [id] => id.clone(),
                [] => {
                    return Err(ApiError::bad_request(format!(
                        "No account called or with the id \"{entry}\" has used this server. \
                         They need to sign in to it from Hydra once; then add them by username \
                         or by the id on the Users screen."
                    )))
                }
                _ => {
                    return Err(ApiError::bad_request(format!(
                        "More than one account on this server has been called \"{name}\". \
                         Add the right one by the id on the Users screen."
                    )))
                }
            }
        };

        if !current.env_admin_users.contains(&id) && !ids.contains(&id) {
            ids.push(id);
        }
    }

    Ok(ids)
}

async fn get_settings(
    State(state): State<AppState>,
    _admin: AdminSession,
    Peer(peer): Peer,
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
    /// Admin accounts, by id or by the username of an account this server
    /// knows; see [`resolve_admins`].
    admin_users: Option<Vec<String>>,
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
async fn record_floor_change(state: &AppState, by: &str, before: Policy, after: Policy) {
    if after.floor_overridden() && (!before.floor_overridden() || before.minimum != after.minimum) {
        crate::events::record(
            state,
            Event::admin(
                by,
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
                by,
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
    admin: AdminSession,
    Peer(peer): Peer,
    headers: HeaderMap,
    Json(request): Json<UpdateRequest>,
) -> ApiResult<Json<Value>> {
    let settings_before = state.settings.read().await.clone();
    let before = settings_before.launcher;
    let launcher_policy = requested_policy(before, &request)?;

    let admin_users = match &request.admin_users {
        Some(entries) => {
            let ids = resolve_admins(&state, &settings_before, entries).await?;
            if ids.is_empty()
                && settings_before.env_admin_users.is_empty()
                && state.config.admin_password.is_empty()
            {
                return Err(ApiError::bad_request(
                    "That would leave nobody able to open the admin panel. Keep at least one \
                     admin account, or set HYDRA_ADMIN_PASSWORD or HYDRA_ADMIN_USERS first.",
                ));
            }
            Some(ids)
        }
        None => None,
    };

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

    if let Some(ids) = &admin_users {
        if *ids != settings_before.admin_users {
            store::set(&state.pool, store::ADMIN_USERS, &ids.join(",")).await?;
        }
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
    end_removed_sessions(&state, &settings_before, &current).await?;
    crate::events::record(
        &state,
        Event::admin(admin.actor(), "admin.settings.updated", "Settings changed").detail(json!({
            "maxBytesPerUser": current.max_bytes_per_user,
            "backupsPerGameLimit": current.backups_per_game_limit,
            "autoDeleteSaves": current.auto_delete_saves,
            "allowedUsers": current.allowed_users,
            "adminUsers": current.admin_users,
            "launcherMinimum": current.launcher.minimum.to_string(),
            "launcherRecommended": current.launcher.recommended.map(|v| v.to_string()),
            "launcherAllowBelowFloor": current.launcher.allow_below_floor,
        })),
    )
    .await;

    record_floor_change(&state, &admin.actor(), before, current.launcher).await;
    record_admin_change(&state, &admin.actor(), &settings_before, &current).await;

    payload(&state, &headers, peer).await
}

/// DELETE /admin/api/settings — clears every override, back to env values.
/// The admin list is kept: who holds the keys is changed on purpose, one
/// account at a time, never as a side effect of resetting the quota — and on
/// a server with no password it is the only way into the panel.
async fn reset_settings(
    State(state): State<AppState>,
    admin: AdminSession,
    Peer(peer): Peer,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    let settings_before = state.settings.read().await.clone();
    let before = settings_before.launcher;

    store::clear_except(&state.pool, &[store::ADMIN_USERS]).await?;
    reload(&state).await;

    crate::events::record(
        &state,
        Event::admin(
            admin.actor(),
            "admin.settings.reset",
            "Settings reset to the environment values",
        ),
    )
    .await;

    let current = state.settings.read().await.clone();
    record_floor_change(&state, &admin.actor(), before, current.launcher).await;

    payload(&state, &headers, peer).await
}

/// Ends the admin sessions of every account that was an admin before a save
/// and isn't after it, so putting one back later doesn't revive its old
/// cookies (see [`super::session::end_sessions`]).
async fn end_removed_sessions(
    state: &AppState,
    before: &RuntimeSettings,
    after: &RuntimeSettings,
) -> ApiResult<()> {
    let removed: Vec<&str> = before
        .env_admin_users
        .iter()
        .chain(&before.admin_users)
        .filter(|id| !after.is_admin(id))
        .map(String::as_str)
        .collect();
    super::session::end_sessions(state, &removed).await
}

/// Records admin accounts being added or removed on their own, so the
/// history shows who handed out (or took away) the keys, and webhooks can
/// alert on it.
async fn record_admin_change(
    state: &AppState,
    by: &str,
    before: &RuntimeSettings,
    after: &RuntimeSettings,
) {
    let added: Vec<&String> = after
        .admin_users
        .iter()
        .filter(|id| !before.admin_users.contains(id))
        .collect();
    let removed: Vec<&String> = before
        .admin_users
        .iter()
        .filter(|id| !after.admin_users.contains(id))
        .collect();
    if added.is_empty() && removed.is_empty() {
        return;
    }

    let summary = match (added.len(), removed.len()) {
        (0, n) => format!("Removed {n} admin account(s)"),
        (n, 0) => format!("Added {n} admin account(s)"),
        (a, r) => format!("Added {a} and removed {r} admin account(s)"),
    };
    crate::events::record(
        state,
        Event::admin(by, "admin.admins.updated", summary)
            .detail(json!({ "added": added, "removed": removed, "adminUsers": after.admin_users }))
            .warning(),
    )
    .await;
}

/// Takes a deleted account off the panel's admin list, so it is not an
/// admin again if it ever signs in to this server anew. Refuses (before
/// anything is deleted) when it is the last way into the panel.
pub(super) async fn check_admin_removable(state: &AppState, id: &str) -> ApiResult<()> {
    let settings = state.settings.read().await;
    let others = settings
        .env_admin_users
        .iter()
        .chain(&settings.admin_users)
        .any(|admin| admin != id);
    if settings.is_admin(id) && !others && state.config.admin_password.is_empty() {
        return Err(ApiError::bad_request(
            "This is the only admin account, and with no HYDRA_ADMIN_PASSWORD nobody could \
             open the admin panel again. Add another admin first.",
        ));
    }
    Ok(())
}

/// See [`check_admin_removable`]; call it first.
pub(super) async fn remove_deleted_admin(state: &AppState, by: &str, id: &str) -> ApiResult<()> {
    let before = state.settings.read().await.clone();
    if before.admin_users.iter().any(|admin| admin == id) {
        let kept: Vec<&str> = before
            .admin_users
            .iter()
            .map(String::as_str)
            .filter(|admin| *admin != id)
            .collect();
        store::set(&state.pool, store::ADMIN_USERS, &kept.join(",")).await?;
        reload(state).await;
        let after = state.settings.read().await.clone();
        record_admin_change(state, by, &before, &after).await;
    }
    super::session::end_sessions(state, &[id]).await
}

async fn reload(state: &AppState) {
    let reloaded = store::load(&state.pool, &state.config).await;
    *state.settings.write().await = reloaded;
}
