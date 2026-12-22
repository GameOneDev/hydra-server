use crate::auth::CurrentUser;
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{Duration, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::collections::BTreeMap;

/// The launcher reports every ~3 minutes, so a single delta anywhere near a
/// full day is a client bug (or tampering) and gets clamped.
const MAX_DELTA_SECONDS: i64 = 24 * 60 * 60;

const DEFAULT_RANGE_DAYS: i64 = 35;
const MAX_RANGE_DAYS: i64 = 366;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportPlaytime {
    pub shop: String,
    pub object_id: String,
    pub delta_in_seconds: i64,
    /// Player-local calendar date (YYYY-MM-DD); server UTC date when absent.
    #[serde(default)]
    pub day: Option<String>,
}

/// POST /profile/playtime — playtime delta reported while a game is running.
pub async fn report(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<ReportPlaytime>,
) -> ApiResult<StatusCode> {
    let shop = payload.shop.trim();
    let object_id = payload.object_id.trim();

    if shop.is_empty() || object_id.is_empty() {
        return Err(ApiError::bad_request("shop and objectId are required"));
    }

    if payload.delta_in_seconds <= 0 {
        return Ok(StatusCode::OK);
    }

    let delta = payload.delta_in_seconds.min(MAX_DELTA_SECONDS);

    let day = match payload.day.as_deref() {
        Some(day) => NaiveDate::parse_from_str(day, "%Y-%m-%d")
            .map_err(|_| ApiError::bad_request("day must be YYYY-MM-DD"))?
            .to_string(),
        None => Utc::now().date_naive().to_string(),
    };

    sqlx::query(
        "INSERT INTO playtime_daily (user_id, day, shop, object_id, seconds, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, day, shop, object_id) DO UPDATE SET
           seconds = seconds + excluded.seconds,
           updated_at = excluded.updated_at",
    )
    .bind(&user.0.id)
    .bind(&day)
    .bind(shop)
    .bind(object_id)
    .bind(delta)
    .bind(Utc::now().to_rfc3339())
    .execute(&state.pool)
    .await?;

    Ok(StatusCode::OK)
}

#[derive(Deserialize)]
pub struct HeatmapQuery {
    #[serde(default)]
    pub days: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GamePlaytime {
    pub shop: String,
    pub object_id: String,
    /// Cached display name; null until something resolves the game's
    /// metadata. Viewers fall back to their local library title.
    pub name: Option<String>,
    pub seconds: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DayPlaytime {
    pub day: String,
    pub total_seconds: i64,
    pub games: Vec<GamePlaytime>,
}

async fn fetch_heatmap(
    state: &AppState,
    user_id: &str,
    days: Option<i64>,
) -> ApiResult<Vec<DayPlaytime>> {
    let days = days.unwrap_or(DEFAULT_RANGE_DAYS).clamp(1, MAX_RANGE_DAYS);
    let since = (Utc::now().date_naive() - Duration::days(days - 1)).to_string();

    let rows = sqlx::query(
        "SELECT p.day, p.shop, p.object_id, p.seconds, g.name AS game_name
         FROM playtime_daily p
         LEFT JOIN game_metadata g ON g.shop = p.shop AND g.object_id = p.object_id
         WHERE p.user_id = ? AND p.day >= ?
         ORDER BY p.day ASC, p.seconds DESC",
    )
    .bind(user_id)
    .bind(&since)
    .fetch_all(&state.pool)
    .await?;

    let mut by_day: BTreeMap<String, Vec<GamePlaytime>> = BTreeMap::new();

    for row in rows {
        by_day
            .entry(row.get("day"))
            .or_default()
            .push(GamePlaytime {
                shop: row.get("shop"),
                object_id: row.get("object_id"),
                name: row.get("game_name"),
                seconds: row.get("seconds"),
            });
    }

    Ok(by_day
        .into_iter()
        .map(|(day, games)| DayPlaytime {
            day,
            total_seconds: games.iter().map(|game| game.seconds).sum(),
            games,
        })
        .collect())
}

/// GET /profile/playtime?days=35 — the caller's own per-day totals with a
/// per-game breakdown, oldest day first. Days with no playtime are omitted.
pub async fn heatmap(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<HeatmapQuery>,
) -> ApiResult<Json<Vec<DayPlaytime>>> {
    Ok(Json(fetch_heatmap(&state, &user.0.id, query.days).await?))
}

/// GET /profile/playtime/{userId}?days=35 — another user's heatmap, for
/// profile pages. Like banners and profile stats, any authenticated user of
/// this server may view it: playtime already appears on Hydra profiles, the
/// daily buckets just add resolution.
pub async fn user_heatmap(
    State(state): State<AppState>,
    _viewer: CurrentUser,
    Path(user_id): Path<String>,
    Query(query): Query<HeatmapQuery>,
) -> ApiResult<Json<Vec<DayPlaytime>>> {
    let mut days = fetch_heatmap(&state, &user_id, query.days).await?;

    let hidden = crate::hidden_games::hidden_set(&state.pool, &user_id).await?;

    for day in &mut days {
        day.games
            .retain(|g| !hidden.contains(&g.shop, &g.object_id));
        day.total_seconds = day.games.iter().map(|g| g.seconds).sum();
    }

    // Drop days that became empty after filtering
    days.retain(|day| !day.games.is_empty());

    Ok(Json(days))
}

/// What the panels' year of playtime can show at once: 53 weeks, and a day for
/// someone west of UTC, whose today is still yesterday here.
pub const GRID_DAYS: i64 = 53 * 7 + 1;

/// The panels' tooltips never show more than a few games of a day.
const GAMES_PER_DAY: usize = 3;

/// Each day of the last `days` with playtime in it, its total and its biggest
/// games: one player's, or everyone's together with how many played.
pub async fn by_day(
    state: &AppState,
    days: i64,
    user_id: Option<&str>,
) -> ApiResult<serde_json::Value> {
    let since = (Utc::now().date_naive() - Duration::days(days - 1)).to_string();

    /* Distinct players per day can't be derived from the per-game grouping
    below (one player may appear under several games). For one player it is
    always one. */
    let players: BTreeMap<String, i64> = if user_id.is_some() {
        BTreeMap::new()
    } else {
        sqlx::query_as(
            "SELECT day, COUNT(DISTINCT user_id) FROM playtime_daily WHERE day >= ? GROUP BY day",
        )
        .bind(&since)
        .fetch_all(&state.pool)
        .await?
        .into_iter()
        .collect()
    };

    /* Left out rather than written as `? IS NULL OR …`, which would read the
    whole table for one player instead of using the index on them. */
    let one_player = match user_id {
        Some(_) => "AND p.user_id = ?2",
        None => "",
    };
    let sql = format!(
        "SELECT p.day, p.shop, p.object_id, SUM(p.seconds) AS seconds, g.name AS game_name
         FROM playtime_daily p
         LEFT JOIN game_metadata g ON g.shop = p.shop AND g.object_id = p.object_id
         WHERE p.day >= ?1 {one_player}
         GROUP BY p.day, p.shop, p.object_id ORDER BY p.day ASC, seconds DESC"
    );
    let mut query = sqlx::query(&sql).bind(&since);
    if let Some(user_id) = user_id {
        query = query.bind(user_id);
    }
    let rows = query.fetch_all(&state.pool).await?;

    /* Totals count every game; the list keeps only the biggest ones. */
    let mut by_day: BTreeMap<String, (i64, Vec<serde_json::Value>)> = BTreeMap::new();
    for row in rows {
        let seconds: i64 = row.get("seconds");
        let (total, games) = by_day.entry(row.get("day")).or_default();
        *total += seconds;
        if games.len() < GAMES_PER_DAY {
            games.push(serde_json::json!({
                "shop": row.get::<String, _>("shop"),
                "objectId": row.get::<String, _>("object_id"),
                "name": row.get::<Option<String>, _>("game_name"),
                "seconds": seconds,
            }));
        }
    }

    Ok(by_day
        .into_iter()
        .map(|(day, (total, games))| {
            serde_json::json!({
                "playerCount": players.get(&day).copied().unwrap_or(1),
                "day": day,
                "totalSeconds": total,
                "games": games,
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TestServer;

    #[tokio::test]
    async fn a_day_holds_one_player_or_everyone() {
        let server = TestServer::start().await;
        server.add_user("bob").await;
        let day = |ago: i64| (Utc::now().date_naive() - Duration::days(ago)).to_string();
        let (first, before) = (day(GRID_DAYS - 1), day(GRID_DAYS));
        for (user, day, game, seconds) in [
            ("alice", &first, "1", 60),
            ("alice", &first, "2", 30),
            ("bob", &first, "1", 5),
            ("alice", &before, "1", 60),
        ] {
            server
                .execute(&format!(
                    "INSERT INTO playtime_daily (user_id, day, shop, object_id, seconds, updated_at)
                     VALUES ('{user}', '{day}', 'steam', '{game}', {seconds}, '2026')"
                ))
                .await;
        }

        let read = |user| by_day(&server.state, GRID_DAYS, user);
        let everyone = read(None).await.expect("everyone's days");
        assert_eq!(everyone.as_array().map(Vec::len), Some(1));
        assert_eq!(everyone[0]["day"], first);
        assert_eq!(everyone[0]["totalSeconds"], 95);
        assert_eq!(everyone[0]["playerCount"], 2);
        assert_eq!(everyone[0]["games"][0]["seconds"], 65);

        let alice = read(Some("alice")).await.expect("alice's days");
        assert_eq!(alice.as_array().map(Vec::len), Some(1));
        assert_eq!(alice[0]["totalSeconds"], 90);
        assert_eq!(alice[0]["playerCount"], 1);
    }
}
