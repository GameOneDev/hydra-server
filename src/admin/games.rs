//! The same data as [`super::saves`], pivoted by game.
//!
//! "Which games is this server actually storing, and for whom" is a different
//! question from "what did this user upload", and answering it by user forces
//! the operator to do the join in their head.

use super::{AdminSession, Paging};
use crate::error::ApiResult;
use crate::games as metadata;
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/admin/api/games", get(list))
        .route("/admin/api/games/{shop}/{object_id}", get(detail))
        .route("/admin/api/games/{shop}/{object_id}/refresh", post(refresh))
}

/// Everything stored or recorded for a game, one row each, by what it is.
///
/// Any of it earns the game a place in the list, the same tables as
/// `games::KNOWN_GAME_IDS`, so nothing is invisible because it arrived through
/// a less common route. Older versions and unfinished uploads bring no bytes:
/// they share files with the save in use.
const GAME_UNION: &str = "
    SELECT CASE status WHEN 'committed' THEN 'cloudSaves' ELSE 'otherVersions' END AS kind,
           user_id, shop, object_id,
           CASE status WHEN 'committed' THEN total_size_in_bytes ELSE 0 END AS bytes,
           0 AS seconds, updated_at AS at
      FROM cloud_save_snapshots
    UNION ALL
    SELECT 'backups', user_id, shop, object_id, artifact_length_in_bytes, 0, created_at
      FROM artifacts
    UNION ALL
    SELECT 'emulationSaves', user_id, shop, object_id, artifact_length_in_bytes, 0, updated_at
      FROM emulation_saves
    UNION ALL
    SELECT 'playtime', user_id, shop, object_id, 0, seconds, updated_at FROM playtime_daily
    UNION ALL
    SELECT 'artwork', user_id, shop, object_id, size_in_bytes, 0, updated_at FROM game_artwork
    UNION ALL
    SELECT 'souvenirs', user_id, shop, object_id, size_in_bytes, 0, created_at FROM souvenirs
    UNION ALL
    SELECT 'achievements', user_id, shop, object_id, 0, 0, updated_at FROM game_achievements
";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    shop: Option<String>,
    #[serde(default)]
    sort: Option<String>,
    #[serde(default)]
    dir: Option<String>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    per_page: Option<i64>,
}

async fn list(
    State(state): State<AppState>,
    _admin: AdminSession,
    Query(query): Query<ListQuery>,
) -> ApiResult<Json<Value>> {
    let paging = Paging::new(query.page, query.per_page);

    let mut filters = vec![
        "t.shop IS NOT NULL".to_string(),
        "COALESCE(t.object_id, '') <> ''".to_string(),
    ];
    let mut binds: Vec<String> = Vec::new();
    if let Some(pattern) = super::like_pattern(query.q.as_deref()) {
        binds.push(pattern);
        filters.push(format!(
            "(g.name LIKE ?{i} ESCAPE '\\' OR t.object_id LIKE ?{i} ESCAPE '\\')",
            i = binds.len()
        ));
    }
    if let Some(shop) = query.shop.as_deref() {
        binds.push(shop.to_string());
        filters.push(format!("t.shop = ?{}", binds.len()));
    }
    let where_clause = filters.join(" AND ");

    let grouped = format!(
        "SELECT t.shop, t.object_id, g.name AS game_name, g.cover_url AS game_cover_url,
                g.fetched_at,
                SUM(t.bytes) AS bytes, SUM(t.kind = 'cloudSaves') AS cloud_saves,
                SUM(t.kind = 'backups') AS backups, SUM(t.seconds) AS seconds,
                COUNT(DISTINCT t.user_id) AS players, MAX(t.at) AS last_at
         FROM ({GAME_UNION}) t
         LEFT JOIN game_metadata g ON g.shop = t.shop AND g.object_id = t.object_id
         WHERE {where_clause}
         GROUP BY t.shop, t.object_id"
    );

    /* Total, how many of it the panel can only show as a raw shop id (the
    screen says so in its own header rather than leaving the operator to count
    warning pills a page at a time), and how many of it take up space. */
    let count_sql = format!(
        "SELECT COUNT(*), SUM(CASE WHEN {unresolved} THEN 1 ELSE 0 END),
                SUM(bytes), SUM(bytes > 0)
         FROM ({grouped})",
        unresolved = metadata::unresolved_name("game_name"),
    );
    let mut count = sqlx::query_as::<_, (i64, Option<i64>, Option<i64>, Option<i64>)>(&count_sql);
    for value in &binds {
        count = count.bind(value);
    }
    let (total, unnamed, matched_bytes, with_bytes) = count.fetch_one(&state.pool).await?;

    let order = super::order_by(
        &[
            ("storage", "bytes"),
            ("players", "players"),
            ("playtime", "seconds"),
            ("name", "COALESCE(game_name, t.object_id) COLLATE NOCASE"),
            ("updated", "last_at"),
        ],
        query.sort.as_deref(),
        query.dir.as_deref(),
        "bytes",
    );

    /* Numbered rather than bare, for the reason spelled out in saves.rs. */
    let (limit_slot, offset_slot) = (binds.len() + 1, binds.len() + 2);
    let page_sql = format!("{grouped} ORDER BY {order} LIMIT ?{limit_slot} OFFSET ?{offset_slot}");
    let mut rows = sqlx::query(&page_sql);
    for value in &binds {
        rows = rows.bind(value);
    }
    let rows = rows
        .bind(paging.per_page())
        .bind(paging.offset())
        .fetch_all(&state.pool)
        .await?;

    let games: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!({
                "game": super::game_ref(row),
                "bytes": row.get::<i64, _>("bytes"),
                "cloudSaves": row.get::<i64, _>("cloud_saves"),
                "backups": row.get::<i64, _>("backups"),
                "playtimeSeconds": row.get::<i64, _>("seconds"),
                "players": row.get::<i64, _>("players"),
                "lastAt": row.get::<Option<String>, _>("last_at"),
                "metadataFetchedAt": row.get::<Option<String>, _>("fetched_at"),
            })
        })
        .collect();

    let mut envelope = paging.envelope(games, total);
    envelope["unnamed"] = json!(unnamed.unwrap_or(0));
    /* All matching games, not this page: what the dashboard's picture of the
    largest ones leaves out. */
    envelope["matchedBytes"] = json!(matched_bytes.unwrap_or(0));
    envelope["withBytes"] = json!(with_bytes.unwrap_or(0));

    Ok(Json(envelope))
}

/// GET /admin/api/games/{shop}/{objectId} — one game and everyone who has
/// something stored for it.
///
/// The name/cover lookup is the cached one, so opening a game the panel has
/// never shown resolves it once and every later view is free.
async fn detail(
    State(state): State<AppState>,
    _admin: AdminSession,
    Path((shop, object_id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let meta = metadata::resolve(&state, &shop, &object_id).await;

    let players = sqlx::query(&format!(
        "SELECT t.user_id, u.display_name, u.username, u.profile_image_url,
                SUM(t.bytes) AS bytes, SUM(t.kind = 'cloudSaves') AS cloud_saves,
                SUM(t.kind = 'backups') AS backups, SUM(t.seconds) AS seconds, MAX(t.at) AS last_at
         FROM ({GAME_UNION}) t
         LEFT JOIN users u ON u.id = t.user_id
         WHERE t.shop = ?1 AND t.object_id = ?2
         GROUP BY t.user_id ORDER BY bytes DESC"
    ))
    .bind(&shop)
    .bind(&object_id)
    .fetch_all(&state.pool)
    .await?;

    let storage = sqlx::query(&format!(
        "SELECT t.kind, SUM(t.bytes) AS bytes, COUNT(*) AS items
         FROM ({GAME_UNION}) t
         WHERE t.shop = ?1 AND t.object_id = ?2
           AND t.kind IN ('cloudSaves', 'backups', 'emulationSaves', 'artwork', 'souvenirs')
         GROUP BY t.kind ORDER BY bytes DESC"
    ))
    .bind(&shop)
    .bind(&object_id)
    .fetch_all(&state.pool)
    .await?;

    /* What the Saves screen calls an older version. A count and no size: older
    versions of a cloud save share files, so their sizes don't add up. */
    let older_versions: i64 = sqlx::query_scalar(
        "SELECT (SELECT COUNT(*) FROM cloud_save_snapshots
                  WHERE shop = ?1 AND object_id = ?2 AND status = 'superseded')
              + (SELECT COUNT(*) FROM emulation_saves
                  WHERE shop = ?1 AND object_id = ?2 AND superseded_at IS NOT NULL)",
    )
    .bind(&shop)
    .bind(&object_id)
    .fetch_one(&state.pool)
    .await?;

    let playtime = sqlx::query(
        "SELECT COALESCE(SUM(seconds), 0) AS seconds, COUNT(DISTINCT day) AS days,
                MIN(day) AS first_day, MAX(day) AS last_day
         FROM playtime_daily WHERE shop = ? AND object_id = ?",
    )
    .bind(&shop)
    .bind(&object_id)
    .fetch_one(&state.pool)
    .await?;

    let artwork = sqlx::query(
        "SELECT kind, source, url, size_in_bytes, updated_at, user_id
         FROM game_artwork WHERE shop = ? AND object_id = ? ORDER BY updated_at DESC",
    )
    .bind(&shop)
    .bind(&object_id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!({
        "game": {
            "shop": shop,
            "objectId": object_id,
            "name": meta.name,
            "coverUrl": meta.cover_url,
        },
        "players": players.iter().map(|row| json!({
            "user": super::user_ref(row),
            "bytes": row.get::<i64, _>("bytes"),
            "cloudSaves": row.get::<i64, _>("cloud_saves"),
            "backups": row.get::<i64, _>("backups"),
            "playtimeSeconds": row.get::<i64, _>("seconds"),
            "lastAt": row.get::<Option<String>, _>("last_at"),
        })).collect::<Vec<_>>(),
        "storage": storage.iter().map(|row| json!({
            "key": row.get::<String, _>("kind"),
            "bytes": row.get::<i64, _>("bytes"),
            "items": row.get::<i64, _>("items"),
        })).collect::<Vec<_>>(),
        "olderVersions": older_versions,
        "playtime": {
            "seconds": playtime.get::<i64, _>("seconds"),
            "days": playtime.get::<i64, _>("days"),
            "firstDay": playtime.get::<Option<String>, _>("first_day"),
            "lastDay": playtime.get::<Option<String>, _>("last_day"),
        },
        "artwork": artwork.iter().map(|row| json!({
            "kind": row.get::<String, _>("kind"),
            "source": row.get::<String, _>("source"),
            "url": row.get::<String, _>("url"),
            "sizeBytes": row.get::<i64, _>("size_in_bytes"),
            "userId": row.get::<String, _>("user_id"),
            "updatedAt": row.get::<String, _>("updated_at"),
        })).collect::<Vec<_>>(),
    })))
}

/// POST /admin/api/games/{shop}/{objectId}/refresh — ask the store again,
/// for the game whose name arrived wrong or never arrived at all.
async fn refresh(
    State(state): State<AppState>,
    _admin: AdminSession,
    Path((shop, object_id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let (meta, found) = metadata::refresh(&state, &shop, &object_id).await;

    Ok(Json(json!({
        "shop": shop,
        "objectId": object_id,
        "name": meta.name,
        "coverUrl": meta.cover_url,
        /* A name with this false is the one from before: the store gave none. */
        "resolved": found,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TestServer;

    /// A game with playtime, and whatever the metadata cache holds for it:
    /// `None` for a game never looked up, `Some` for one that was.
    async fn a_game(server: &TestServer, object_id: &str, name: Option<&str>) {
        let now = chrono::Utc::now().to_rfc3339();
        server
            .execute(&format!(
                "INSERT INTO playtime_daily (user_id, day, shop, object_id, seconds, updated_at)
                 VALUES ('alice', '2026-01-01', 'steam', '{object_id}', 60, '{now}')"
            ))
            .await;

        if let Some(name) = name {
            server
                .execute(&format!(
                    "INSERT INTO game_metadata (shop, object_id, name, fetched_at)
                     VALUES ('steam', '{object_id}', '{name}', '{now}')"
                ))
                .await;
        }
    }

    async fn listing(server: &TestServer) -> Value {
        sorted(server, None).await
    }

    async fn sorted(server: &TestServer, sort: Option<&str>) -> Value {
        let Json(value) = list(
            State(server.state.clone()),
            AdminSession { expires_at: 0 },
            Query(ListQuery {
                q: None,
                shop: None,
                sort: sort.map(str::to_string),
                dir: None,
                page: None,
                per_page: None,
            }),
        )
        .await
        .expect("the listing");

        value
    }

    #[tokio::test]
    async fn the_listing_sorts_by_every_column_it_offers() {
        let server = TestServer::start().await;
        a_game(&server, "1", Some("Alpha")).await;
        a_game(&server, "2", Some("beta")).await;

        for sort in ["storage", "players", "playtime", "name", "updated"] {
            let data = sorted(&server, Some(sort)).await;
            assert_eq!(data["total"], 2, "{sort}");
        }
        let data = sorted(&server, Some("name")).await;
        assert_eq!(data["rows"][0]["game"]["name"], "beta");
    }

    #[tokio::test]
    async fn the_listing_counts_the_games_it_can_only_show_as_an_id() {
        let server = TestServer::start().await;
        a_game(&server, "1", Some("A Game")).await;
        a_game(&server, "2", None).await;
        /* Cached, looked up, and still nameless — the store answered with
        nothing usable. The screen shows this one as its id too. */
        a_game(&server, "3", Some("  ")).await;

        let data = listing(&server).await;

        assert_eq!(data["total"], 3);
        assert_eq!(data["unnamed"], 2);
    }

    /// The sidebar counts `KNOWN_GAME_IDS` and this screen lists its own
    /// union. A game in only one of them makes the two disagree.
    #[tokio::test]
    async fn the_listing_holds_every_game_the_server_counts() {
        let server = TestServer::start().await;
        a_game(&server, "1", None).await;
        server
            .execute(
                "INSERT INTO emulation_saves
                    (id, user_id, platform, emulator, save_identity, artifact_length_in_bytes,
                     shop, object_id, is_uploaded, created_at, updated_at)
                 VALUES ('e', 'alice', 'ps2', 'pcsx2', 'SLUS-1', 700, 'launchbox', '9', 1, '2026', '2026'),
                        ('n', 'alice', 'ps2', 'pcsx2', 'SLUS-2', 50, NULL, NULL, 1, '2026', '2026')",
            )
            .await;
        server
            .execute(
                "INSERT INTO cloud_save_snapshots
                    (id, user_id, shop, object_id, version, status, aggregate_hash,
                     total_size_in_bytes, created_at, updated_at)
                 VALUES ('s', 'alice', 'steam', '7', 1, 'superseded', 'h', 900, '2026', '2026')",
            )
            .await;

        let data = listing(&server).await;
        let known: i64 = server
            .scalar(&format!(
                "SELECT COUNT(*) FROM ({})",
                metadata::KNOWN_GAME_IDS
            ))
            .await;

        assert_eq!(data["total"], known);
        assert_eq!(data["rows"][0]["game"]["objectId"], "9");
        assert_eq!(data["matchedBytes"], 700);
        assert_eq!(
            data["withBytes"], 1,
            "only the emulation save takes up space"
        );
    }

    #[tokio::test]
    async fn an_empty_listing_counts_nothing() {
        let server = TestServer::start().await;
        let data = listing(&server).await;
        assert_eq!(
            (&data["total"], &data["withBytes"], &data["matchedBytes"]),
            (&json!(0), &json!(0), &json!(0))
        );
    }

    #[tokio::test]
    async fn a_refresh_that_finds_no_name_says_so_and_keeps_the_old_one() {
        let server = TestServer::start().await;
        /* No Epic catalogue id, so nothing is asked over the network. */
        server
            .execute(
                "INSERT INTO game_metadata (shop, object_id, name, fetched_at)
                 VALUES ('epic', 'game', 'Known Game', '2026')",
            )
            .await;

        let Json(answer) = refresh(
            State(server.state.clone()),
            AdminSession { expires_at: 0 },
            Path(("epic".to_string(), "game".to_string())),
        )
        .await
        .expect("the refresh");

        assert_eq!(answer["resolved"], false);
        assert_eq!(answer["name"], "Known Game");
    }

    /// Older versions are left out of the bytes and of the saves in use, so
    /// without a count of their own a game that has only those looks empty.
    #[tokio::test]
    async fn a_game_counts_its_older_versions() {
        let server = TestServer::start().await;
        a_game(&server, "7", Some("A Game")).await;
        server
            .execute(
                "INSERT INTO cloud_save_snapshots
                    (id, user_id, shop, object_id, version, status, aggregate_hash,
                     total_size_in_bytes, created_at, updated_at)
                 VALUES ('old', 'alice', 'steam', '7', 1, 'superseded', 'h', 900, '2026', '2026'),
                        ('unfinished', 'alice', 'steam', '7', 2, 'pending', 'h', 900, '2026', '2026'),
                        ('elsewhere', 'alice', 'steam', '8', 1, 'superseded', 'h', 900, '2026', '2026')",
            )
            .await;
        server
            .execute(
                "INSERT INTO emulation_saves
                    (id, user_id, platform, emulator, save_identity, artifact_length_in_bytes,
                     shop, object_id, is_uploaded, superseded_at, created_at, updated_at)
                 VALUES ('was', 'alice', 'ps2', 'pcsx2', 'S', 50, 'steam', '7', 1, '2026', '2026', '2026'),
                        ('is', 'alice', 'ps2', 'pcsx2', 'S', 70, 'steam', '7', 1, NULL, '2026', '2026')",
            )
            .await;

        let Json(data) = detail(
            State(server.state.clone()),
            AdminSession { expires_at: 0 },
            Path(("steam".into(), "7".into())),
        )
        .await
        .expect("the game");

        assert_eq!(data["olderVersions"], 2);
        assert_eq!(data["players"][0]["cloudSaves"], 0);
        assert_eq!(
            data["storage"],
            json!([{ "key": "emulationSaves", "bytes": 120, "items": 2 }])
        );
    }
}
