//! What a signed-in player can see and do with their own data.
//!
//! Every query here is filtered by the session's user id, and every mutation
//! re-checks ownership before touching a row — a portal user must never be
//! able to name someone else's save and have it work.

use super::PortalSession;
use crate::error::{ApiError, ApiResult};
use crate::events::Event;
use crate::state::AppState;
use crate::{cloud_saves, downloads, storage};
use axum::extract::{Path, Query, State};
use axum::response::Redirect;
use axum::routing::{delete, get};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/portal/api/overview", get(overview))
        .route("/portal/api/saves", get(saves))
        .route("/portal/api/library", get(library))
        .route("/portal/api/playtime", get(playtime))
        .route("/portal/api/cloud-saves/{id}", delete(delete_snapshot))
        .route("/portal/api/cloud-saves/{id}/files", get(snapshot_files))
        .route(
            "/portal/api/cloud-saves/{id}/files/{hash}/download",
            get(download_snapshot_file),
        )
        .route("/portal/api/souvenirs/{id}", delete(delete_souvenir))
        .route("/portal/api/backups/{id}", delete(delete_backup))
        .route("/portal/api/backups/{id}/download", get(download_backup))
        .route(
            "/portal/api/emulation-saves/{id}",
            delete(delete_emulation_save),
        )
        .route(
            "/portal/api/emulation-saves/{id}/download",
            get(download_emulation_save),
        )
}

/// GET /portal/api/overview — "what have I got here, and how much room is
/// left".
async fn overview(State(state): State<AppState>, portal: PortalSession) -> ApiResult<Json<Value>> {
    let quota = crate::limits::for_user(&state, &portal.user_id)
        .await?
        .max_bytes_per_user;
    let used = storage::used_bytes(&state, &portal.user_id).await?;

    let row = sqlx::query(
        "SELECT
            (SELECT COUNT(*) FROM cloud_save_snapshots s
              WHERE s.user_id = ?1 AND s.status = 'committed') AS cloud_saves,
            (SELECT COUNT(*) FROM artifacts a WHERE a.user_id = ?1) AS backups,
            (SELECT COUNT(*) FROM emulation_saves e WHERE e.user_id = ?1) AS emulation_saves,
            (SELECT COUNT(*) FROM game_achievements g WHERE g.user_id = ?1) AS achievement_games,
            (SELECT COUNT(*) FROM game_artwork w WHERE w.user_id = ?1) AS artwork,
            (SELECT COALESCE(SUM(seconds), 0) FROM playtime_daily p WHERE p.user_id = ?1)
              AS playtime_seconds,
            (SELECT COALESCE(SUM(size_in_bytes), 0) FROM cloud_save_blobs b WHERE b.user_id = ?1)
              AS cloud_save_bytes,
            (SELECT COALESCE(SUM(artifact_length_in_bytes), 0) FROM artifacts a WHERE a.user_id = ?1)
              AS backup_bytes,
            (SELECT COALESCE(SUM(artifact_length_in_bytes), 0) FROM emulation_saves e
              WHERE e.user_id = ?1) AS emulation_bytes,
            (SELECT COALESCE(SUM(size_in_bytes), 0) FROM game_artwork w WHERE w.user_id = ?1)
              AS artwork_bytes,
            (SELECT COUNT(*) FROM souvenirs v
              WHERE v.user_id = ?1 AND v.status = 'ready' AND v.is_uploaded = 1) AS souvenirs,
            (SELECT COALESCE(SUM(size_in_bytes), 0) FROM souvenirs v WHERE v.user_id = ?1)
              AS souvenir_bytes,
            (SELECT COUNT(*) FROM hd_screenshots h WHERE h.user_id = ?1) AS hd_screenshots,
            (SELECT COALESCE(SUM(size_in_bytes), 0) FROM hd_screenshots h WHERE h.user_id = ?1)
              AS hd_screenshot_bytes,
            (SELECT launcher_version FROM users u WHERE u.id = ?1) AS launcher_version",
    )
    .bind(&portal.user_id)
    .fetch_one(&state.pool)
    .await?;

    let activity = sqlx::query(&format!(
        "SELECT {} {} WHERE e.user_id = ? AND e.category = 'sync' ORDER BY e.at DESC LIMIT 15",
        crate::events::EVENT_COLUMNS,
        crate::events::EVENT_JOINS
    ))
    .bind(&portal.user_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!({
        "usedBytes": used,
        "quotaBytes": quota,
        "quotaRatio": if quota > 0 { used as f64 / quota as f64 } else { 0.0 },
        "counts": {
            "cloudSaves": row.get::<i64, _>("cloud_saves"),
            "backups": row.get::<i64, _>("backups"),
            "emulationSaves": row.get::<i64, _>("emulation_saves"),
            "achievementGames": row.get::<i64, _>("achievement_games"),
            "artwork": row.get::<i64, _>("artwork"),
            "souvenirs": row.get::<i64, _>("souvenirs"),
            "hdScreenshots": row.get::<i64, _>("hd_screenshots"),
        },
        "playtimeSeconds": row.get::<i64, _>("playtime_seconds"),
        "launcherVersion": row.get::<Option<String>, _>("launcher_version"),
        "storage": [
            { "key": "cloudSaves", "label": "Cloud saves", "bytes": row.get::<i64, _>("cloud_save_bytes") },
            { "key": "backups", "label": "Save backups", "bytes": row.get::<i64, _>("backup_bytes") },
            { "key": "emulationSaves", "label": "Emulation saves", "bytes": row.get::<i64, _>("emulation_bytes") },
            { "key": "artwork", "label": "Custom images", "bytes": row.get::<i64, _>("artwork_bytes") },
            { "key": "souvenirs", "label": "Souvenirs", "bytes": row.get::<i64, _>("souvenir_bytes") },
            { "key": "hdScreenshots", "label": "HD screenshots", "bytes": row.get::<i64, _>("hd_screenshot_bytes") },
        ],
        "devices": crate::admin::devices(&state, &portal.user_id).await?,
        "activity": activity.iter().map(own_event).collect::<Vec<_>>(),
    })))
}

/// An event as its subject may see it. Who caused it, from which address, and
/// the detail behind it stay with the operator: for a reported souvenir those
/// name the person who reported it and what they wrote.
fn own_event(row: &sqlx::sqlite::SqliteRow) -> Value {
    let mut event = crate::events::row_json(row);
    if let Some(fields) = event.as_object_mut() {
        for private in ["actor", "detail", "ip"] {
            fields.remove(private);
        }
    }
    event
}

/// Every save the signed-in user has here, all three kinds in one list.
const SAVES: &str = "
    SELECT 'cloud' AS kind, s.id, s.shop, s.object_id, s.total_size_in_bytes AS size_bytes,
           s.updated_at AS at, s.hostname, s.platform, s.status AS state,
           s.file_count, s.version, NULL AS label, NULL AS detail, 0 AS is_frozen
      FROM cloud_save_snapshots s WHERE s.user_id = ?1
    UNION ALL
    SELECT 'legacy', a.id, a.shop, a.object_id, a.artifact_length_in_bytes, a.created_at,
           a.hostname, a.platform,
           CASE WHEN a.is_uploaded = 1 THEN 'uploaded' ELSE 'pending' END,
           NULL, NULL, a.label, a.download_option_title, a.is_frozen
      FROM artifacts a WHERE a.user_id = ?1
    UNION ALL
    SELECT 'emulation', e.id, e.shop, e.object_id, e.artifact_length_in_bytes, e.updated_at,
           e.hostname, e.platform,
           CASE WHEN e.superseded_at IS NOT NULL THEN 'superseded'
                WHEN e.is_uploaded = 1 THEN 'uploaded' ELSE 'pending' END,
           NULL, NULL, COALESCE(e.label, e.file_name), e.emulator, 0
      FROM emulation_saves e WHERE e.user_id = ?1";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavesQuery {
    #[serde(default)]
    r#type: Option<String>,
}

async fn saves(
    State(state): State<AppState>,
    portal: PortalSession,
    Query(query): Query<SavesQuery>,
) -> ApiResult<Json<Value>> {
    let kind = query
        .r#type
        .filter(|kind| matches!(kind.as_str(), "cloud" | "legacy" | "emulation"));

    let rows = sqlx::query(&format!(
        "SELECT x.*, g.name AS game_name, g.cover_url AS game_cover_url
         FROM ({SAVES}) x
         LEFT JOIN game_metadata g ON g.shop = x.shop AND g.object_id = x.object_id
         WHERE (?2 IS NULL OR x.kind = ?2)
         ORDER BY x.at DESC"
    ))
    .bind(&portal.user_id)
    .bind(&kind)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .iter()
        .map(|row| json!({
            "kind": row.get::<String, _>("kind"),
            "id": row.get::<String, _>("id"),
            "game": crate::admin::game_ref(row),
            "sizeBytes": row.get::<i64, _>("size_bytes"),
            "at": row.get::<String, _>("at"),
            "hostname": row.get::<Option<String>, _>("hostname"),
            "platform": row.get::<Option<String>, _>("platform"),
            "state": row.get::<String, _>("state"),
            "fileCount": row.get::<Option<i64>, _>("file_count"),
            "version": row.get::<Option<i64>, _>("version"),
            "label": row.get::<Option<String>, _>("label"),
            "detail": row.get::<Option<String>, _>("detail"),
            "isFrozen": row.get::<i64, _>("is_frozen") != 0,
        }))
        .collect::<Vec<_>>())))
}

/// Achievements, artwork, souvenirs, shared backups and synced download
/// sources.
async fn library(State(state): State<AppState>, portal: PortalSession) -> ApiResult<Json<Value>> {
    let achievements = sqlx::query(
        "SELECT ga.remote_game_id, ga.shop, ga.object_id, ga.updated_at,
                t.total,
                (SELECT COUNT(*) FROM json_each(ga.achievements) entry
                  WHERE json_extract(entry.value, '$.unlockTime') IS NOT NULL
                     OR json_extract(entry.value, '$.unlockedAt') IS NOT NULL) AS unlocked,
                g.name AS game_name, g.cover_url AS game_cover_url
         FROM game_achievements ga
         LEFT JOIN game_metadata g ON g.shop = ga.shop AND g.object_id = ga.object_id
         LEFT JOIN game_achievement_totals t ON t.shop = ga.shop AND t.object_id = ga.object_id
         WHERE ga.user_id = ? ORDER BY ga.updated_at DESC",
    )
    .bind(&portal.user_id)
    .fetch_all(&state.pool)
    .await?;

    let artwork = sqlx::query(
        "SELECT w.*, g.name AS game_name, g.cover_url AS game_cover_url
         FROM game_artwork w
         LEFT JOIN game_metadata g ON g.shop = w.shop AND g.object_id = w.object_id
         WHERE w.user_id = ? ORDER BY w.updated_at DESC",
    )
    .bind(&portal.user_id)
    .fetch_all(&state.pool)
    .await?;

    let souvenirs = sqlx::query(
        "SELECT v.id, v.shop, v.object_id, v.image_key, v.size_in_bytes, v.visibility,
                v.captured_at, v.primary_achievement_name,
                json_array_length(v.achievement_names) AS achievement_count,
                (SELECT COUNT(*) FROM souvenir_likes l WHERE l.souvenir_id = v.id) AS likes,
                g.name AS game_name, g.cover_url AS game_cover_url
         FROM souvenirs v
         LEFT JOIN game_metadata g ON g.shop = v.shop AND g.object_id = v.object_id
         WHERE v.user_id = ? AND v.status = 'ready' AND v.is_uploaded = 1
         ORDER BY v.captured_at DESC",
    )
    .bind(&portal.user_id)
    .fetch_all(&state.pool)
    .await?;

    /* Both directions of sharing: what this user shared out, and what other
    people shared with them (which the launcher can restore). */
    let shared_out = sqlx::query(
        "SELECT sh.recipient_user_id, sh.created_at, a.label, a.shop, a.object_id,
                a.artifact_length_in_bytes AS size_bytes,
                g.name AS game_name, g.cover_url AS game_cover_url,
                r.display_name AS other_name
         FROM artifact_shares sh
         JOIN artifacts a ON a.id = sh.artifact_id
         LEFT JOIN game_metadata g ON g.shop = a.shop AND g.object_id = a.object_id
         LEFT JOIN users r ON r.id = sh.recipient_user_id
         WHERE sh.owner_user_id = ? ORDER BY sh.created_at DESC",
    )
    .bind(&portal.user_id)
    .fetch_all(&state.pool)
    .await?;

    let shared_with_me = sqlx::query(
        "SELECT sh.owner_user_id, sh.created_at, a.label, a.shop, a.object_id,
                a.artifact_length_in_bytes AS size_bytes,
                g.name AS game_name, g.cover_url AS game_cover_url,
                o.display_name AS other_name
         FROM artifact_shares sh
         JOIN artifacts a ON a.id = sh.artifact_id
         LEFT JOIN game_metadata g ON g.shop = a.shop AND g.object_id = a.object_id
         LEFT JOIN users o ON o.id = sh.owner_user_id
         WHERE sh.recipient_user_id = ? ORDER BY sh.created_at DESC",
    )
    .bind(&portal.user_id)
    .fetch_all(&state.pool)
    .await?;

    let sources =
        sqlx::query("SELECT * FROM download_sources WHERE user_id = ? ORDER BY created_at DESC")
            .bind(&portal.user_id)
            .fetch_all(&state.pool)
            .await?;

    let share_json = |row: &sqlx::sqlite::SqliteRow| {
        json!({
            "game": crate::admin::game_ref(row),
            "label": row.get::<Option<String>, _>("label"),
            "sizeBytes": row.get::<i64, _>("size_bytes"),
            "otherName": row.get::<Option<String>, _>("other_name"),
            "createdAt": row.get::<String, _>("created_at"),
        })
    };

    Ok(Json(json!({
        "achievements": achievements.iter().map(|row| json!({
            "remoteGameId": row.get::<String, _>("remote_game_id"),
            "game": crate::admin::game_ref(row),
            "total": crate::achievement_totals::total(row),
            "unlocked": row.get::<i64, _>("unlocked"),
            "updatedAt": row.get::<String, _>("updated_at"),
        })).collect::<Vec<_>>(),
        "artwork": artwork.iter().map(|row| json!({
            "game": crate::admin::game_ref(row),
            "kind": row.get::<String, _>("kind"),
            "source": row.get::<String, _>("source"),
            "url": row.get::<String, _>("url"),
            "sizeBytes": row.get::<i64, _>("size_in_bytes"),
            "updatedAt": row.get::<String, _>("updated_at"),
        })).collect::<Vec<_>>(),
        "souvenirs": souvenirs.iter().map(|row| json!({
            "id": row.get::<String, _>("id"),
            "game": crate::admin::game_ref(row),
            "url": format!(
                "{}/{}",
                state.config.public_url,
                row.get::<String, _>("image_key").trim_start_matches('/')
            ),
            "primaryAchievementName": row.get::<Option<String>, _>("primary_achievement_name"),
            "achievementCount": row.get::<i64, _>("achievement_count"),
            "sizeBytes": row.get::<i64, _>("size_in_bytes"),
            "visibility": row.get::<String, _>("visibility"),
            "capturedAt": row.get::<i64, _>("captured_at"),
            "likes": row.get::<i64, _>("likes"),
        })).collect::<Vec<_>>(),
        "sharedOut": shared_out.iter().map(share_json).collect::<Vec<_>>(),
        "sharedWithMe": shared_with_me.iter().map(share_json).collect::<Vec<_>>(),
        "downloadSources": sources.iter().map(|row| json!({
            "name": row.get::<Option<String>, _>("name"),
            "url": row.get::<String, _>("url"),
            "createdAt": row.get::<String, _>("created_at"),
        })).collect::<Vec<_>>(),
    })))
}

async fn playtime(State(state): State<AppState>, portal: PortalSession) -> ApiResult<Json<Value>> {
    let days =
        crate::playtime::by_day(&state, crate::playtime::GRID_DAYS, Some(&portal.user_id)).await?;
    Ok(Json(days))
}

// ---------------------------------------------------------------------------
// Owned-row actions
// ---------------------------------------------------------------------------

/// Confirms the row belongs to the session before anything touches it.
async fn owned(state: &AppState, table: &str, id: &str, user_id: &str) -> ApiResult<()> {
    let sql = match table {
        "cloud_save_snapshots" => {
            "SELECT id FROM cloud_save_snapshots WHERE id = ? AND user_id = ?"
        }
        "artifacts" => "SELECT id FROM artifacts WHERE id = ? AND user_id = ?",
        "emulation_saves" => "SELECT id FROM emulation_saves WHERE id = ? AND user_id = ?",
        _ => return Err(ApiError::internal("unknown table")),
    };

    let found: Option<String> = sqlx::query_scalar(sql)
        .bind(id)
        .bind(user_id)
        .fetch_optional(&state.pool)
        .await?;

    /* Not-found rather than forbidden: someone probing ids should not learn
    which ones exist on other accounts. */
    found
        .map(|_| ())
        .ok_or_else(|| ApiError::not_found("this save is no longer here"))
}

async fn snapshot_files(
    State(state): State<AppState>,
    portal: PortalSession,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    owned(&state, "cloud_save_snapshots", &id, &portal.user_id).await?;

    let rows = sqlx::query(
        "SELECT f.*, b.hash IS NOT NULL AS stored
         FROM cloud_save_snapshot_files f
         LEFT JOIN cloud_save_blobs b ON b.user_id = ? AND b.hash = f.hash
         WHERE f.snapshot_id = ? ORDER BY f.raw_path, f.relative_path",
    )
    .bind(&portal.user_id)
    .bind(&id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .iter()
        .map(|row| json!({
            "rawPath": row.get::<String, _>("raw_path"),
            "relativePath": row.get::<String, _>("relative_path"),
            "hash": row.get::<String, _>("hash"),
            "sizeBytes": row.get::<i64, _>("size_in_bytes"),
            "lastModifiedAt": row.get::<String, _>("last_modified_at"),
            "stored": row.get::<i64, _>("stored") != 0,
        }))
        .collect::<Vec<_>>())))
}

async fn download_snapshot_file(
    State(state): State<AppState>,
    portal: PortalSession,
    Path((id, hash)): Path<(String, String)>,
    Query(query): Query<downloads::FileQuery>,
) -> ApiResult<Redirect> {
    owned(&state, "cloud_save_snapshots", &id, &portal.user_id).await?;

    let url = downloads::snapshot_file_url(&state, &id, &hash, query.path.as_deref()).await?;
    Ok(Redirect::temporary(&url))
}

async fn delete_snapshot(
    State(state): State<AppState>,
    portal: PortalSession,
    Path(id): Path<String>,
    Query(query): Query<storage::DeleteQuery>,
) -> ApiResult<Json<Value>> {
    owned(&state, "cloud_save_snapshots", &id, &portal.user_id).await?;

    let before = storage::used_bytes(&state, &portal.user_id).await?;

    storage::delete_save_row(&state, "cloud_save_snapshots", &id, &query).await?;
    sqlx::query("DELETE FROM cloud_save_snapshot_files WHERE snapshot_id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await?;

    cloud_saves::collect_orphan_blobs(&state, &portal.user_id).await?;
    let after = storage::used_bytes(&state, &portal.user_id).await?;

    crate::events::record(
        &state,
        Event::sync(
            "cloud_save.deleted",
            &portal.user_id,
            "Deleted a cloud save from the portal",
        )
        .detail(json!({ "snapshotId": id, "via": "portal" }))
        .size(before - after),
    )
    .await;

    Ok(Json(json!({ "ok": true, "freedBytes": before - after })))
}

async fn download_backup(
    State(state): State<AppState>,
    portal: PortalSession,
    Path(id): Path<String>,
) -> ApiResult<Redirect> {
    owned(&state, "artifacts", &id, &portal.user_id).await?;
    let url = downloads::backup_url(&state, &id).await?;
    Ok(Redirect::temporary(&url))
}

async fn delete_backup(
    State(state): State<AppState>,
    portal: PortalSession,
    Path(id): Path<String>,
    Query(query): Query<storage::DeleteQuery>,
) -> ApiResult<Json<Value>> {
    owned(&state, "artifacts", &id, &portal.user_id).await?;

    let size: i64 =
        sqlx::query_scalar("SELECT artifact_length_in_bytes FROM artifacts WHERE id = ?")
            .bind(&id)
            .fetch_one(&state.pool)
            .await?;

    storage::delete_save_row(&state, "artifacts", &id, &query).await?;
    storage::delete_object(&state, &format!("artifacts/{id}.tar")).await;

    crate::events::record(
        &state,
        Event::sync(
            "backup.deleted",
            &portal.user_id,
            "Deleted a save backup from the portal",
        )
        .detail(json!({ "artifactId": id, "via": "portal" }))
        .size(size),
    )
    .await;

    Ok(Json(json!({ "ok": true, "freedBytes": size })))
}

/// DELETE /portal/api/souvenirs/{id} — a player removing their own screenshot.
///
/// The launcher can do this from the profile too; someone who captured a
/// souvenir they would rather nobody saw shouldn't have to start a game to get
/// rid of it.
async fn delete_souvenir(
    State(state): State<AppState>,
    portal: PortalSession,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let freed = crate::souvenirs::delete_owned(&state, &portal.user_id, &id).await?;

    Ok(Json(json!({ "ok": true, "freedBytes": freed })))
}

async fn download_emulation_save(
    State(state): State<AppState>,
    portal: PortalSession,
    Path(id): Path<String>,
) -> ApiResult<Redirect> {
    owned(&state, "emulation_saves", &id, &portal.user_id).await?;
    let url = downloads::emulation_save_url(&state, &id).await?;
    Ok(Redirect::temporary(&url))
}

async fn delete_emulation_save(
    State(state): State<AppState>,
    portal: PortalSession,
    Path(id): Path<String>,
    Query(query): Query<storage::DeleteQuery>,
) -> ApiResult<Json<Value>> {
    owned(&state, "emulation_saves", &id, &portal.user_id).await?;

    let size: i64 =
        sqlx::query_scalar("SELECT artifact_length_in_bytes FROM emulation_saves WHERE id = ?")
            .bind(&id)
            .fetch_one(&state.pool)
            .await?;

    storage::delete_save_row(&state, "emulation_saves", &id, &query).await?;
    storage::delete_object(&state, &format!("emulation-saves/{id}.bin")).await;

    crate::events::record(
        &state,
        Event::sync(
            "emulation_save.deleted",
            &portal.user_id,
            "Deleted an emulation save from the portal",
        )
        .detail(json!({ "saveId": id, "via": "portal" }))
        .size(size),
    )
    .await;

    Ok(Json(json!({ "ok": true, "freedBytes": size })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TestServer;

    /// A report names the person who made it. The player whose picture was
    /// reported reads this feed, and must not learn who that was.
    #[tokio::test]
    async fn the_activity_does_not_say_who_reported_a_souvenir() {
        let server = TestServer::start().await;
        server.add_user("owner").await;
        crate::events::record(
            &server.state,
            Event::sync(
                "souvenir.reported",
                "owner",
                "A souvenir was reported (spam)",
            )
            .actor("user:reporter")
            .ip(Some("203.0.113.9".into()))
            .detail(json!({ "reporterUserId": "reporter", "description": "their words" })),
        )
        .await;

        let portal = PortalSession {
            user_id: "owner".into(),
        };
        let Json(data) = overview(State(server.state.clone()), portal)
            .await
            .expect("the overview");

        assert_eq!(data["activity"][0]["kind"], "souvenir.reported");
        let sent = data["activity"].to_string();
        for private in ["reporter\"", "their words", "203.0.113.9"] {
            assert!(!sent.contains(private), "{private} reached the player");
        }
    }

    /// Two games without a shop have nothing else to tell them apart.
    #[tokio::test]
    async fn achievements_carry_the_id_the_launcher_gave_the_game() {
        let server = TestServer::start().await;
        server
            .execute(
                "INSERT INTO game_achievements (user_id, remote_game_id, achievements, updated_at)
                 VALUES ('alice', 'r1', '[]', '2026-02'), ('alice', 'r2', '[]', '2026-01')",
            )
            .await;

        let portal = PortalSession {
            user_id: "alice".into(),
        };
        let Json(data) = library(State(server.state.clone()), portal)
            .await
            .expect("the library");

        assert_eq!(data["achievements"][0]["remoteGameId"], "r1");
        assert_eq!(data["achievements"][1]["remoteGameId"], "r2");
    }

    /// A launcher syncs only what was unlocked, so the length of that list
    /// says nothing about how many there are.
    #[tokio::test]
    async fn an_achievement_total_is_the_stores_or_unknown() {
        let server = TestServer::start().await;
        server
            .execute(
                "INSERT INTO game_achievements
                    (user_id, remote_game_id, shop, object_id, achievements, updated_at)
                 VALUES ('alice', 'known', 'steam', '1', '[{\"name\":\"A\",\"unlockTime\":1}]', '2026-04'),
                        ('alice', 'no-answer', 'steam', '2', '[{\"name\":\"A\",\"unlockTime\":1}]', '2026-03'),
                        ('alice', 'not-asked', 'epic', '1', '[{\"name\":\"A\",\"unlockTime\":1}]', '2026-02'),
                        ('alice', 'shrunk', 'steam', '3',
                         '[{\"name\":\"A\",\"unlockTime\":1},{\"name\":\"B\",\"unlockTime\":2}]', '2026-01')",
            )
            .await;
        server
            .execute(
                "INSERT INTO game_achievement_totals (shop, object_id, total, check_again_at)
                 VALUES ('steam', '1', 50, '2026'), ('steam', '2', NULL, '2026'),
                        ('steam', '3', 1, '2026')",
            )
            .await;

        let portal = PortalSession {
            user_id: "alice".into(),
        };
        let Json(data) = library(State(server.state.clone()), portal)
            .await
            .expect("the library");

        let totals: Vec<_> = data["achievements"]
            .as_array()
            .expect("the games")
            .iter()
            .map(|game| (game["unlocked"].as_i64(), game["total"].as_i64()))
            .collect();
        assert_eq!(
            totals,
            [
                (Some(1), Some(50)),
                (Some(1), None),
                (Some(1), None),
                (Some(2), None),
            ]
        );
    }

    #[tokio::test]
    async fn only_the_owner_gets_a_download() {
        let server = TestServer::start().await;
        server.add_user("bob").await;
        server
            .execute(
                "INSERT INTO artifacts
                    (id, user_id, shop, object_id, artifact_length_in_bytes, is_uploaded,
                     created_at, updated_at)
                 VALUES ('b', 'alice', 'steam', '1', 10, 1, '2026-01-02T03:04:05Z', '2026')",
            )
            .await;

        for (user, allowed) in [("alice", true), ("bob", false)] {
            let portal = PortalSession {
                user_id: user.into(),
            };
            let answer =
                download_backup(State(server.state.clone()), portal, Path("b".into())).await;
            assert_eq!(answer.is_ok(), allowed, "{user}");
        }
    }
}
