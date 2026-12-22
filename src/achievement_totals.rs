//! How many achievements a Steam game has in all.
//!
//! The launcher syncs only what a player unlocked, so a synced list can say
//! "34" but never "of 50"; counting the list itself made every game look
//! finished. Steam publishes the whole list per app id, without a key, also
//! for games it no longer sells. A background task asks once per game that has
//! achievements here, and again every week, since games gain achievements.
//!
//! Only the app id is sent. No other store has such a list, so for its games
//! the total stays unknown and only the unlocked count is shown.

use crate::games;
use crate::state::AppState;
use chrono::{DateTime, Duration, Utc};
use serde_json::Value;
use sqlx::sqlite::SqliteRow;
use sqlx::Row;

const STEAM_API: &str = "https://api.steampowered.com";

/// How often the task looks for games that came in since.
const IDLE: std::time::Duration = std::time::Duration::from_secs(60);

/// Between two questions, so a freshly imported library isn't one burst.
const PAUSE: std::time::Duration = std::time::Duration::from_millis(500);

const RECHECK_AFTER_DAYS: i64 = 7;

/// How long a game Steam gave no usable answer for waits, and the task itself
/// once [`GIVE_UP_AFTER`] of them came in a row.
const RETRY_AFTER_MINUTES: i64 = 15;
const GIVE_UP_AFTER: usize = 3;

pub fn spawn(state: AppState) {
    tokio::spawn(async move {
        /* An offline server would otherwise repeat this every few minutes. */
        let mut told = false;

        loop {
            match look_up_due(&state, STEAM_API).await {
                Ok(()) => {
                    told = false;
                    tokio::time::sleep(IDLE).await;
                }
                Err(problem) => {
                    if !told {
                        tracing::warn!("achievement totals are not available: {problem}");
                        told = true;
                    }
                    tokio::time::sleep(std::time::Duration::from_secs(
                        RETRY_AFTER_MINUTES as u64 * 60,
                    ))
                    .await;
                }
            }
        }
    });
}

/// The total to show next to `unlocked`, from a row that selects both.
///
/// None when it isn't known, and also when more is unlocked than the store
/// lists: the game gained or dropped achievements since, so the number is no
/// measure of what this player has.
pub fn total(row: &SqliteRow) -> Option<i64> {
    let unlocked: i64 = row.get("unlocked");
    row.get::<Option<i64>, _>("total")
        .filter(|total| *total >= unlocked)
}

/// A sync that brings more unlocks than the store listed means the game grew;
/// ask again rather than wait out the week. At most once a day, for a game
/// that dropped achievements and stays that way.
pub async fn outgrown(
    state: &AppState,
    shop: &str,
    object_id: &str,
    unlocked: usize,
) -> sqlx::Result<()> {
    let now = Utc::now();
    sqlx::query(
        "UPDATE game_achievement_totals SET check_again_at = ?
         WHERE shop = ? AND object_id = ? AND total < ? AND check_again_at < ?",
    )
    .bind(now.to_rfc3339())
    .bind(shop)
    .bind(object_id)
    .bind(unlocked as i64)
    .bind((now + Duration::days(RECHECK_AFTER_DAYS - 1)).to_rfc3339())
    .execute(&state.pool)
    .await?;

    Ok(())
}

/// Asks for every game that is due. An error means Steam can't be asked right
/// now; the games not reached stay due.
async fn look_up_due(state: &AppState, api: &str) -> Result<(), String> {
    let games = due(state, Utc::now())
        .await
        .map_err(|err| err.to_string())?;
    let mut failed_in_a_row = 0;

    for (index, app_id) in games.iter().enumerate() {
        if index > 0 {
            tokio::time::sleep(PAUSE).await;
        }

        let answer = ask(state, api, app_id).await;
        record(state, app_id, &answer)
            .await
            .map_err(|err| err.to_string())?;

        match answer {
            Ok(_) => failed_in_a_row = 0,
            Err(problem) => {
                tracing::debug!("no achievement total for Steam app {app_id}: {problem}");
                failed_in_a_row += 1;
                if failed_in_a_row == GIVE_UP_AFTER {
                    return Err(problem);
                }
            }
        }
    }

    Ok(())
}

/// Steam games with achievements here whose total is missing or old, the ones
/// never asked about first.
async fn due(state: &AppState, now: DateTime<Utc>) -> sqlx::Result<Vec<String>> {
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT ga.object_id
         FROM (SELECT DISTINCT shop, object_id FROM game_achievements WHERE shop = 'steam') ga
         LEFT JOIN game_achievement_totals t ON t.shop = ga.shop AND t.object_id = ga.object_id
         WHERE ga.object_id IS NOT NULL
           AND (t.check_again_at IS NULL OR t.check_again_at <= ?)
         ORDER BY t.check_again_at, ga.object_id",
    )
    .bind(now.to_rfc3339())
    .fetch_all(&state.pool)
    .await?;

    /* Object ids are what a launcher sent. */
    Ok(ids
        .into_iter()
        .filter(|id| games::is_lookupable("steam", id) && id.parse::<u32>().is_ok())
        .collect())
}

/// The number of achievements Steam lists for a game, None for a game without.
async fn ask(state: &AppState, api: &str, app_id: &str) -> Result<Option<i64>, String> {
    let response = state
        .http
        .get(format!(
            "{api}/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/"
        ))
        .query(&[("gameid", app_id)])
        .send()
        .await
        .map_err(|err| err.to_string())?;
    let status = response.status();
    let body = response.json::<Value>().await;

    /* A game without achievements is a 403 with an empty object. Any other
    403 comes from something in between, like a proxy. */
    if status == reqwest::StatusCode::FORBIDDEN
        && matches!(&body, Ok(Value::Object(fields)) if fields.is_empty())
    {
        return Ok(None);
    }
    if !status.is_success() {
        return Err(format!("Steam answered {status}"));
    }

    let body = body.map_err(|err| err.to_string())?;
    let listed = body
        .get("achievementpercentages")
        .ok_or("Steam sent no achievement list")?
        .get("achievements")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);

    Ok((listed > 0).then_some(listed as i64))
}

/// Stores an answer. A question that got none keeps the total from before and
/// is asked again soon.
async fn record(
    state: &AppState,
    app_id: &str,
    answer: &Result<Option<i64>, String>,
) -> sqlx::Result<()> {
    let wait = match answer {
        Ok(_) => Duration::days(RECHECK_AFTER_DAYS),
        Err(_) => Duration::minutes(RETRY_AFTER_MINUTES),
    };

    sqlx::query(
        "INSERT INTO game_achievement_totals (shop, object_id, total, check_again_at)
         VALUES ('steam', ?1, ?2, ?3)
         ON CONFLICT(shop, object_id) DO UPDATE SET
           total = CASE WHEN ?4 THEN excluded.total ELSE game_achievement_totals.total END,
           check_again_at = excluded.check_again_at",
    )
    .bind(app_id)
    .bind(answer.as_ref().ok().copied().flatten())
    .bind((Utc::now() + wait).to_rfc3339())
    .bind(answer.is_ok())
    .execute(&state.pool)
    .await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TestServer;
    use axum::extract::Query;
    use axum::http::StatusCode;
    use std::collections::HashMap;

    /// Stands in for Steam: 50 achievements for app 1, none for app 2, an
    /// empty list for app 3, a proxy's refusal for app 4, and broken for the
    /// rest.
    async fn steam() -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let answer = |Query(query): Query<HashMap<String, String>>| async move {
            let list = |count: usize| {
                let entry = serde_json::json!({ "name": "A", "percent": "1.0" });
                serde_json::json!({
                    "achievementpercentages": { "achievements": vec![entry; count] }
                })
                .to_string()
            };
            match query["gameid"].as_str() {
                "1" => (StatusCode::OK, list(50)),
                "2" => (StatusCode::FORBIDDEN, "{}".to_string()),
                "3" => (StatusCode::OK, list(0)),
                "4" => (StatusCode::FORBIDDEN, "<h1>Blocked</h1>".to_string()),
                _ => (StatusCode::BAD_GATEWAY, String::new()),
            }
        };
        let app = axum::Router::new().route(
            "/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/",
            axum::routing::get(answer),
        );
        tokio::spawn(async move { axum::serve(listener, app).await });
        format!("http://{address}")
    }

    async fn synced(server: &TestServer, shop: &str, object_id: &str) {
        server
            .execute(&format!(
                "INSERT INTO game_achievements
                    (user_id, remote_game_id, shop, object_id, achievements, updated_at)
                 VALUES ('alice', '{shop}-{object_id}', '{shop}', '{object_id}', '[]', '2026')"
            ))
            .await;
    }

    async fn stored(server: &TestServer, app_id: &str) -> Option<Option<i64>> {
        sqlx::query_scalar("SELECT total FROM game_achievement_totals WHERE object_id = ?")
            .bind(app_id)
            .fetch_optional(&server.state.pool)
            .await
            .expect("the stored total")
    }

    #[tokio::test]
    async fn every_steam_game_gets_its_total_once() {
        let server = TestServer::start().await;
        for id in ["1", "2", "3", "not-an-id", "99999999999"] {
            synced(&server, "steam", id).await;
        }
        synced(&server, "epic", "1").await;
        server.add_user("bob").await;
        server
            .execute(
                "INSERT INTO game_achievements
                    (user_id, remote_game_id, shop, object_id, achievements, updated_at)
                 VALUES ('bob', 'b', 'steam', '1', '[]', '2026'),
                        ('bob', 'c', 'steam', NULL, '[]', '2026')",
            )
            .await;

        let now = Utc::now();
        assert_eq!(due(&server.state, now).await.unwrap(), ["1", "2", "3"]);
        look_up_due(&server.state, &steam().await)
            .await
            .expect("answers");

        assert_eq!(stored(&server, "1").await, Some(Some(50)));
        assert_eq!(stored(&server, "2").await, Some(None));
        assert_eq!(stored(&server, "3").await, Some(None));

        let now = Utc::now();
        assert!(due(&server.state, now).await.unwrap().is_empty());
        assert_eq!(
            due(&server.state, now + Duration::days(RECHECK_AFTER_DAYS))
                .await
                .unwrap()
                .len(),
            3,
            "asked again after a week"
        );
    }

    #[tokio::test]
    async fn a_failed_question_keeps_the_total_and_is_asked_again() {
        let server = TestServer::start().await;
        synced(&server, "steam", "4").await;
        server
            .execute(
                "INSERT INTO game_achievement_totals (shop, object_id, total, check_again_at)
                 VALUES ('steam', '4', 12, '2026-01-01T00:00:00+00:00')",
            )
            .await;

        look_up_due(&server.state, &steam().await)
            .await
            .expect("one failure is about the game");

        assert_eq!(stored(&server, "4").await, Some(Some(12)));
        let now = Utc::now();
        assert!(due(&server.state, now).await.unwrap().is_empty());
        let later = now + Duration::minutes(RETRY_AFTER_MINUTES);
        assert_eq!(due(&server.state, later).await.unwrap(), ["4"]);
    }

    #[tokio::test]
    async fn an_outage_stops_the_round_and_leaves_the_rest_due() {
        let server = TestServer::start().await;
        for id in ["5", "6", "7", "8"] {
            synced(&server, "steam", id).await;
        }

        assert!(look_up_due(&server.state, &steam().await).await.is_err());
        assert_eq!(due(&server.state, Utc::now()).await.unwrap(), ["8"]);
    }

    #[tokio::test]
    async fn a_game_that_grew_is_asked_about_again() {
        let server = TestServer::start().await;
        synced(&server, "steam", "1").await;
        record(&server.state, "1", &Ok(Some(50))).await.unwrap();
        let due_now = || async { due(&server.state, Utc::now()).await.unwrap().len() };

        outgrown(&server.state, "steam", "1", 51).await.unwrap();
        assert_eq!(due_now().await, 0, "asked less than a day ago");

        server
            .execute(&format!(
                "UPDATE game_achievement_totals SET check_again_at = '{}'",
                (Utc::now() + Duration::days(RECHECK_AFTER_DAYS - 2)).to_rfc3339()
            ))
            .await;
        outgrown(&server.state, "steam", "1", 50).await.unwrap();
        assert_eq!(due_now().await, 0, "everything unlocked is not more");
        outgrown(&server.state, "steam", "1", 51).await.unwrap();
        assert_eq!(due_now().await, 1);
    }
}
