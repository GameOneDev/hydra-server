//! The dashboard: what this server holds, what changed lately, and anything
//! that needs an operator's attention.

use super::AdminSession;
use crate::error::ApiResult;
use crate::events::counted;
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/admin/api/overview", get(overview))
        .route("/admin/api/trends", get(trends))
        .route("/admin/api/playtime", get(playtime_heatmap))
}

/// A save that hasn't finished uploading after this long is stuck, not slow.
const STALE_UPLOAD_HOURS: i64 = 24;

async fn scalar(state: &AppState, sql: &str) -> ApiResult<i64> {
    Ok(sqlx::query_scalar(sql).fetch_one(&state.pool).await?)
}

/// GET /admin/api/overview — every headline number on one screen.
///
/// Deliberately one round trip: these are cheap aggregates over a small
/// database, and a dashboard that paints in six waves feels broken.
async fn overview(State(state): State<AppState>, _admin: AdminSession) -> ApiResult<Json<Value>> {
    let now = Utc::now();
    let day_7 = (now - Duration::days(7)).to_rfc3339();
    let day_30 = (now - Duration::days(30)).to_rfc3339();
    let stale_before = (now - Duration::hours(STALE_UPLOAD_HOURS)).to_rfc3339();

    let users: i64 = scalar(&state, "SELECT COUNT(*) FROM users").await?;
    let blocked: i64 = scalar(&state, "SELECT COUNT(*) FROM users WHERE is_blocked = 1").await?;
    let active_7d: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE last_seen_at >= ?")
        .bind(&day_7)
        .fetch_one(&state.pool)
        .await?;
    let active_30d: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE last_seen_at >= ?")
        .bind(&day_30)
        .fetch_one(&state.pool)
        .await?;
    let new_7d: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE created_at >= ?")
        .bind(&day_7)
        .fetch_one(&state.pool)
        .await?;

    let cloud_saves: i64 = scalar(
        &state,
        "SELECT COUNT(*) FROM cloud_save_snapshots WHERE status = 'committed'",
    )
    .await?;
    let cloud_files: i64 = scalar(
        &state,
        "SELECT COALESCE(SUM(file_count), 0) FROM cloud_save_snapshots WHERE status = 'committed'",
    )
    .await?;
    let cloud_bytes: i64 = scalar(
        &state,
        "SELECT COALESCE(SUM(size_in_bytes), 0) FROM cloud_save_blobs",
    )
    .await?;
    let cloud_logical_bytes: i64 = scalar(
        &state,
        "SELECT COALESCE(SUM(total_size_in_bytes), 0) FROM cloud_save_snapshots
         WHERE status = 'committed'",
    )
    .await?;
    let pending_snapshots: i64 = scalar(
        &state,
        "SELECT COUNT(*) FROM cloud_save_snapshots WHERE status = 'pending'",
    )
    .await?;
    let stuck_snapshots: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM cloud_save_snapshots WHERE status = 'pending' AND created_at < ?",
    )
    .bind(&stale_before)
    .fetch_one(&state.pool)
    .await?;

    let backups: i64 = scalar(&state, "SELECT COUNT(*) FROM artifacts").await?;
    let backup_bytes: i64 = scalar(
        &state,
        "SELECT COALESCE(SUM(artifact_length_in_bytes), 0) FROM artifacts",
    )
    .await?;
    let frozen_backups: i64 =
        scalar(&state, "SELECT COUNT(*) FROM artifacts WHERE is_frozen = 1").await?;
    let shares: i64 = scalar(&state, "SELECT COUNT(*) FROM artifact_shares").await?;
    let stuck_backups: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM artifacts WHERE is_uploaded = 0 AND created_at < ?",
    )
    .bind(&stale_before)
    .fetch_one(&state.pool)
    .await?;

    let emulation_saves: i64 = scalar(&state, "SELECT COUNT(*) FROM emulation_saves").await?;
    let emulation_bytes: i64 = scalar(
        &state,
        "SELECT COALESCE(SUM(artifact_length_in_bytes), 0) FROM emulation_saves",
    )
    .await?;

    let artwork: i64 = scalar(
        &state,
        "SELECT COUNT(*) FROM game_artwork WHERE size_in_bytes > 0",
    )
    .await?;
    let artwork_linked: i64 = scalar(
        &state,
        "SELECT COUNT(*) FROM game_artwork WHERE size_in_bytes = 0",
    )
    .await?;
    let artwork_bytes: i64 = scalar(
        &state,
        "SELECT COALESCE(SUM(size_in_bytes), 0) FROM game_artwork",
    )
    .await?;

    let souvenirs: i64 = scalar(
        &state,
        "SELECT COUNT(*) FROM souvenirs WHERE status = 'ready' AND is_uploaded = 1",
    )
    .await?;
    let souvenir_bytes: i64 = scalar(
        &state,
        "SELECT COALESCE(SUM(size_in_bytes), 0) FROM souvenirs",
    )
    .await?;

    let hd_screenshots: i64 = scalar(&state, "SELECT COUNT(*) FROM hd_screenshots").await?;
    let hd_screenshot_bytes: i64 = scalar(
        &state,
        "SELECT COALESCE(SUM(size_in_bytes), 0) FROM hd_screenshots",
    )
    .await?;
    /* Reservations whose upload never arrived. Sweepable from Maintenance,
    and worth surfacing next to the other stuck-upload counts. */
    let stuck_souvenirs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM souvenirs WHERE status = 'pending' AND created_at < ?",
    )
    .bind(&stale_before)
    .fetch_one(&state.pool)
    .await?;
    let souvenir_reports: i64 = scalar(&state, "SELECT COUNT(*) FROM souvenir_reports").await?;
    /* Pictures with a report nobody has acted on yet. Handled ones stay on
    the Reports screen, out of the alert. */
    let open_reports = super::reports::open_total(&state).await?;

    let achievement_games: i64 = scalar(&state, "SELECT COUNT(*) FROM game_achievements").await?;
    let achievements_unlocked: i64 = scalar(
        &state,
        "SELECT COALESCE(SUM(
            (SELECT COUNT(*) FROM json_each(ga.achievements) entry
             WHERE json_extract(entry.value, '$.unlockTime') IS NOT NULL
                OR json_extract(entry.value, '$.unlockedAt') IS NOT NULL)
         ), 0) FROM game_achievements ga",
    )
    .await?;

    let download_sources: i64 = scalar(&state, "SELECT COUNT(*) FROM download_sources").await?;
    let playtime_seconds: i64 = scalar(
        &state,
        "SELECT COALESCE(SUM(seconds), 0) FROM playtime_daily",
    )
    .await?;

    /* A game counts once no matter how many ways it shows up here. */
    let games: i64 = scalar(
        &state,
        &format!("SELECT COUNT(*) FROM ({})", crate::games::KNOWN_GAME_IDS),
    )
    .await?;

    /* Blobs the database expects but disk may not have: reported as a count
    only — the storage screen does the expensive per-file verification. */
    let missing_blobs: i64 = scalar(
        &state,
        "SELECT COUNT(*) FROM (
             SELECT DISTINCT f.hash, s.user_id
             FROM cloud_save_snapshot_files f
             JOIN cloud_save_snapshots s ON s.id = f.snapshot_id
             WHERE s.status = 'committed'
               AND NOT EXISTS (
                 SELECT 1 FROM cloud_save_blobs b
                 WHERE b.user_id = s.user_id AND b.hash = f.hash
               )
         )",
    )
    .await?;

    /* WAL/SHM files hold data not yet checkpointed into the main file, so
    count them into the database size too. */
    let db_path = state.config.database_path();
    let mut database_bytes: u64 = 0;
    for suffix in ["", "-wal", "-shm"] {
        let path = std::path::PathBuf::from(format!("{}{suffix}", db_path.display()));
        if let Ok(meta) = tokio::fs::metadata(&path).await {
            database_bytes += meta.len();
        }
    }

    let current = state.settings.read().await.clone();

    /* `>=`, not `>`: the endpoints refuse when `used + declared` passes the
    quota and no declared size is ever less than a byte, so an account
    sitting exactly on its quota is one whose next upload is already
    refused. That is what the alert below says, and
    `storage::exceeds_quota` is the same boundary asked of one byte. */
    let quota = crate::limits::quota_expr("u", "?1");
    let over_quota: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM users u
          WHERE {quota} > 0 AND ({}) >= {quota}",
        super::users::used_bytes_expr()
    ))
    .bind(current.max_bytes_per_user as i64)
    .fetch_one(&state.pool)
    .await?;

    /* Summed from the metered-table list rather than from the per-category
    figures above, which are shaped for display and drifted once already. */
    let stored_bytes: i64 = scalar(
        &state,
        &format!("SELECT {}", crate::storage::stored_bytes_expr()),
    )
    .await?;

    /* NULL is not a version: it is an account that hasn't synced from a
    launcher since this landed. */
    let launchers = sqlx::query(
        "SELECT launcher_version AS version, COUNT(*) AS users,
                MAX(last_seen_at) AS last_seen_at
         FROM users GROUP BY launcher_version
         ORDER BY users DESC, version DESC",
    )
    .fetch_all(&state.pool)
    .await?;

    let failed_tasks: Vec<String> = sqlx::query_scalar(
        "SELECT id FROM scheduled_tasks WHERE last_status = 'error' ORDER BY id",
    )
    .fetch_all(&state.pool)
    .await?;

    /* Alerts are the panel's reason to be checked at all: each is a condition
    an operator would want to act on, with the screen that acts on it. */
    let mut alerts: Vec<Value> = Vec::new();
    let mut alert = |level: &str, title: String, detail: String, label: &str, route: &str| {
        alerts.push(json!({
            "level": level,
            "title": title,
            "detail": detail,
            "action": { "label": label, "route": route },
        }));
    };

    if missing_blobs > 0 {
        alert(
            "critical",
            format!("{} missing from disk", counted(missing_blobs as usize, "save file")),
            "A cloud save lists files this server no longer has, so restoring it would come back incomplete.".into(),
            "Check integrity",
            "#/storage",
        );
    }
    if !failed_tasks.is_empty() {
        let titles: Vec<&str> = failed_tasks
            .iter()
            .filter_map(|id| crate::jobs::find(id).map(|job| job.title))
            .collect();
        /* One failure goes straight to its log. */
        let route = match failed_tasks.as_slice() {
            [only] => format!("#/schedule?task={only}"),
            _ => "#/schedule".into(),
        };
        alert(
            "warning",
            format!(
                "{} failed last time",
                counted(failed_tasks.len(), "scheduled task")
            ),
            format!(
                "{}. The log of the run says what went wrong.",
                titles.join(", ")
            ),
            "See the log",
            &route,
        );
    }
    if open_reports > 0 {
        alert(
            "warning",
            format!(
                "{} to review",
                counted(open_reports as usize, "reported souvenir")
            ),
            "A player flagged a screenshot on someone’s profile. You can keep it, hide it or delete it.".into(),
            "Review reports",
            "#/reports",
        );
    }
    if over_quota > 0 {
        alert(
            "warning",
            format!("{} out of space", counted(over_quota as usize, "user")),
            "New uploads are refused until they free some space or their quota is raised.".into(),
            "Review users",
            "#/users?sort=storage",
        );
    }
    if stuck_snapshots > 0 {
        alert(
            "warning",
            format!(
                "{} never finished uploading",
                counted(stuck_snapshots as usize, "cloud save")
            ),
            format!("Started more than {STALE_UPLOAD_HOURS} hours ago. Nothing can be restored from an unfinished save. The sweep clears it."),
            "Open the sweep",
            "#/schedule?task=sweep-pending",
        );
    }
    if stuck_backups > 0 {
        alert(
            "warning",
            format!(
                "{} never finished uploading",
                counted(stuck_backups as usize, "save backup")
            ),
            format!("Started more than {STALE_UPLOAD_HOURS} hours ago. The launcher probably closed in the middle of it."),
            "Review backups",
            "#/saves?type=legacy&state=pending",
        );
    }
    if stuck_souvenirs > 0 {
        alert(
            "warning",
            format!(
                "{} never finished uploading",
                counted(stuck_souvenirs as usize, "souvenir")
            ),
            format!("Started more than {STALE_UPLOAD_HOURS} hours ago. They show on nobody’s profile. The sweep frees their space."),
            "Open the sweep",
            "#/schedule?task=sweep-pending",
        );
    }
    if blocked > 0 {
        alert(
            "info",
            counted(blocked as usize, "blocked user"),
            "They keep what they stored but can’t sync.".into(),
            "Review users",
            "#/users?status=blocked",
        );
    }

    Ok(Json(json!({
        "server": {
            "version": env!("CARGO_PKG_VERSION"),
            "uptimeSeconds": (now - state.started_at).num_seconds(),
            "startedAt": state.started_at.to_rfc3339(),
            "publicUrl": state.config.public_url,
            "officialApiUrl": state.config.official_api_url,
            "databaseBytes": database_bytes,
            "storedBytes": stored_bytes,
        },
        "settings": {
            "maxBytesPerUser": current.max_bytes_per_user,
            "backupsPerGameLimit": current.backups_per_game_limit,
            "autoDeleteSaves": current.auto_delete_saves,
            "allowedUsers": current.allowed_users,
        },
        "users": {
            "total": users,
            "blocked": blocked,
            "active7d": active_7d,
            "active30d": active_30d,
            "new7d": new_7d,
            "overQuota": over_quota,
            "launchers": launchers.iter().map(|row| json!({
                "version": row.get::<Option<String>, _>("version"),
                "users": row.get::<i64, _>("users"),
                "lastSeenAt": row.get::<Option<String>, _>("last_seen_at"),
            })).collect::<Vec<_>>(),
        },
        "cloudSaves": {
            "committed": cloud_saves,
            "pending": pending_snapshots,
            "stuck": stuck_snapshots,
            "files": cloud_files,
            "bytes": cloud_bytes,
            "logicalBytes": cloud_logical_bytes,
            "missingBlobs": missing_blobs,
        },
        "backups": {
            "total": backups,
            "frozen": frozen_backups,
            "shared": shares,
            "stuck": stuck_backups,
            "bytes": backup_bytes,
        },
        "emulationSaves": { "total": emulation_saves, "bytes": emulation_bytes },
        "artwork": { "uploaded": artwork, "linked": artwork_linked, "bytes": artwork_bytes },
        "achievements": { "games": achievement_games, "unlocked": achievements_unlocked },
        "souvenirs": {
            "total": souvenirs,
            "stuck": stuck_souvenirs,
            "reports": souvenir_reports,
            "openReports": open_reports,
            "bytes": souvenir_bytes,
        },
        "hdScreenshots": { "total": hd_screenshots, "bytes": hd_screenshot_bytes },
        "library": { "games": games, "playtimeSeconds": playtime_seconds, "downloadSources": download_sources },
        "storage": storage_breakdown(
            cloud_bytes,
            backup_bytes,
            emulation_bytes,
            artwork_bytes,
            souvenir_bytes,
            hd_screenshot_bytes,
        ),
        "alerts": alerts,
    })))
}

/// The one storage split the whole panel uses, in the fixed order the chart
/// palette assigns colours by. Categories never reorder by size — a category
/// keeps its colour when it shrinks to nothing.
pub(crate) fn storage_breakdown(
    cloud: i64,
    backups: i64,
    emulation: i64,
    artwork: i64,
    souvenirs: i64,
    hd_screenshots: i64,
) -> Vec<Value> {
    vec![
        json!({ "key": "cloudSaves", "label": "Cloud saves", "bytes": cloud }),
        json!({ "key": "backups", "label": "Save backups", "bytes": backups }),
        json!({ "key": "emulationSaves", "label": "Emulation saves", "bytes": emulation }),
        json!({ "key": "artwork", "label": "Custom images", "bytes": artwork }),
        json!({ "key": "souvenirs", "label": "Souvenirs", "bytes": souvenirs }),
        json!({ "key": "hdScreenshots", "label": "HD screenshots", "bytes": hd_screenshots }),
    ]
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrendsQuery {
    #[serde(default)]
    days: Option<i64>,
}

/// GET /admin/api/trends — daily series behind the dashboard charts, plus the
/// leaderboards that make "what is this server actually storing" answerable.
async fn trends(
    State(state): State<AppState>,
    _admin: AdminSession,
    Query(query): Query<TrendsQuery>,
) -> ApiResult<Json<Value>> {
    let days = query.days.unwrap_or(30).clamp(7, 180);
    let since = (Utc::now() - Duration::days(days - 1))
        .date_naive()
        .to_string();

    /* substr(at, 1, 10) turns an RFC3339 timestamp into its calendar day
    without pulling every row into memory to parse it. The size of an event
    counts only where it is something a launcher sent: deletions carry the
    bytes they freed, and a database backup its own size. */
    let rows = sqlx::query(
        "SELECT substr(at, 1, 10) AS day, category, COUNT(*) AS events,
                COALESCE(SUM(CASE WHEN kind IN (
                    'cloud_save.committed', 'backup.created', 'emulation_save.synced',
                    'souvenir.synced', 'hd_screenshot.uploaded'
                ) THEN size_bytes END), 0) AS bytes
         FROM events
         WHERE substr(at, 1, 10) >= ?
         GROUP BY day, category ORDER BY day ASC",
    )
    .bind(&since)
    .fetch_all(&state.pool)
    .await?;

    let mut by_day: std::collections::BTreeMap<String, serde_json::Map<String, Value>> =
        Default::default();
    for row in &rows {
        let day: String = row.get("day");
        let category: String = row.get("category");
        let entry = by_day.entry(day).or_default();
        entry.insert(category, json!(row.get::<i64, _>("events")));
        let bytes: i64 = row.get("bytes");
        let total = entry
            .get("bytes")
            .and_then(Value::as_i64)
            .unwrap_or_default();
        entry.insert("bytes".into(), json!(total + bytes));
    }

    let series: Vec<Value> = by_day
        .into_iter()
        .map(|(day, counts)| {
            let mut entry = counts;
            entry.insert("day".into(), json!(day));
            Value::Object(entry)
        })
        .collect();

    let top_users = sqlx::query(&format!(
        "SELECT u.id AS user_id, u.display_name, u.username, u.profile_image_url,
                ({}) AS bytes
         FROM users u ORDER BY bytes DESC LIMIT 5",
        super::users::used_bytes_expr()
    ))
    .fetch_all(&state.pool)
    .await?;

    let top_games = sqlx::query(
        "SELECT t.shop, t.object_id, g.name AS game_name, g.cover_url AS game_cover_url,
                SUM(t.bytes) AS bytes, COUNT(DISTINCT t.user_id) AS players,
                COALESCE((SELECT SUM(p.seconds) FROM playtime_daily p
                          WHERE p.shop = t.shop AND p.object_id = t.object_id), 0) AS seconds
         FROM (
             SELECT user_id, shop, object_id, total_size_in_bytes AS bytes
               FROM cloud_save_snapshots WHERE status = 'committed'
             UNION ALL
             SELECT user_id, shop, object_id, artifact_length_in_bytes FROM artifacts
         ) t
         LEFT JOIN game_metadata g ON g.shop = t.shop AND g.object_id = t.object_id
         GROUP BY t.shop, t.object_id ORDER BY bytes DESC LIMIT 5",
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!({
        "days": days,
        "series": series,
        "topUsers": top_users.iter().map(|row| json!({
            "user": super::user_ref(row),
            "bytes": row.get::<i64, _>("bytes"),
        })).collect::<Vec<_>>(),
        "topGames": top_games.iter().map(|row| json!({
            "game": super::game_ref(row),
            "bytes": row.get::<i64, _>("bytes"),
            "players": row.get::<i64, _>("players"),
            "playtimeSeconds": row.get::<i64, _>("seconds"),
        })).collect::<Vec<_>>(),
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlaytimeQuery {
    #[serde(default)]
    days: Option<i64>,
    #[serde(default)]
    user_id: Option<String>,
}

/// GET /admin/api/playtime?days=372[&userId=…] — daily playtime buckets,
/// aggregated across every user unless a userId is given.
async fn playtime_heatmap(
    State(state): State<AppState>,
    _admin: AdminSession,
    Query(query): Query<PlaytimeQuery>,
) -> ApiResult<Json<Value>> {
    const MOST: i64 = crate::playtime::GRID_DAYS;
    let days = query.days.unwrap_or(MOST).clamp(1, MOST);
    let value = crate::playtime::by_day(&state, days, query.user_id.as_deref()).await?;
    Ok(Json(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TestServer;

    #[tokio::test]
    async fn uploaded_bytes_are_what_launchers_sent() {
        let server = TestServer::start().await;
        let now = Utc::now().to_rfc3339();
        for (kind, category, bytes) in [
            ("cloud_save.committed", "sync", 1),
            ("backup.created", "sync", 10),
            ("emulation_save.synced", "sync", 100),
            ("souvenir.synced", "sync", 1_000),
            ("hd_screenshot.uploaded", "sync", 10_000),
            ("cloud_save.deleted", "sync", 100_000),
            ("admin.user.deleted", "admin", 100_000),
            ("system.backup", "system", 100_000),
        ] {
            server
                .execute(&format!(
                    "INSERT INTO events (at, kind, category, summary, size_bytes)
                     VALUES ('{now}', '{kind}', '{category}', '', {bytes})"
                ))
                .await;
        }

        let Json(data) = trends(
            State(server.state.clone()),
            AdminSession { expires_at: 0 },
            Query(TrendsQuery { days: None }),
        )
        .await
        .expect("the trends");

        let today = &data["series"][0];
        assert_eq!(today["bytes"], 11_111);
        assert_eq!(
            (&today["sync"], &today["admin"], &today["system"]),
            (&json!(6), &json!(1), &json!(1))
        );
    }
}
