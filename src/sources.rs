use crate::auth::CurrentUser;
use crate::error::ApiResult;
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadSource {
    pub id: String,
    pub url: String,
    pub name: Option<String>,
    pub created_at: String,
}

/// GET /profile/download-sources — sources synced across the user's devices.
pub async fn list(
    State(state): State<AppState>,
    user: CurrentUser,
) -> ApiResult<Json<Vec<DownloadSource>>> {
    let rows = sqlx::query(
        "SELECT id, url, name, created_at FROM download_sources
         WHERE user_id = ? ORDER BY created_at ASC",
    )
    .bind(&user.0.id)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(
        rows.iter()
            .map(|row| DownloadSource {
                id: row.get("id"),
                url: row.get("url"),
                name: row.get("name"),
                created_at: row.get("created_at"),
            })
            .collect(),
    ))
}

#[derive(Deserialize)]
pub struct AddSources {
    #[serde(default)]
    pub urls: Vec<String>,
    #[serde(default)]
    pub name: Option<String>,
}

/// POST /profile/download-sources { urls: [...] }
pub async fn add(
    State(state): State<AppState>,
    user: CurrentUser,
    Json(payload): Json<AddSources>,
) -> ApiResult<StatusCode> {
    let now = Utc::now().to_rfc3339();

    for url in payload.urls.iter().filter(|url| !url.trim().is_empty()) {
        sqlx::query(
            "INSERT INTO download_sources (id, user_id, url, name, created_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(user_id, url) DO NOTHING",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&user.0.id)
        .bind(url.trim())
        .bind(&payload.name)
        .bind(&now)
        .execute(&state.pool)
        .await?;
    }

    Ok(StatusCode::OK)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveQuery {
    /// `downloadSourceId` is what the launcher sends (4.x and 5.x).
    #[serde(default, alias = "downloadSourceId")]
    pub id: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    /// `all` is what the launcher sends: `all=true` for "remove all", and
    /// `all=false` beside a single source.
    #[serde(default, alias = "all")]
    pub remove_all: Option<String>,
}

/// DELETE /profile/download-sources?url=…|id=…|removeAll=true
/// (also the launcher's own `all=…&downloadSourceId=…` form)
pub async fn remove(
    State(state): State<AppState>,
    user: CurrentUser,
    Query(query): Query<RemoveQuery>,
) -> ApiResult<StatusCode> {
    if matches!(query.remove_all.as_deref(), Some("true" | "1")) {
        sqlx::query("DELETE FROM download_sources WHERE user_id = ?")
            .bind(&user.0.id)
            .execute(&state.pool)
            .await?;
        return Ok(StatusCode::OK);
    }

    if let Some(id) = &query.id {
        sqlx::query("DELETE FROM download_sources WHERE user_id = ? AND id = ?")
            .bind(&user.0.id)
            .bind(id)
            .execute(&state.pool)
            .await?;
    }

    if let Some(url) = &query.url {
        sqlx::query("DELETE FROM download_sources WHERE user_id = ? AND url = ?")
            .bind(&user.0.id)
            .bind(url)
            .execute(&state.pool)
            .await?;
    }

    Ok(StatusCode::OK)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TestServer;

    async fn add_source(server: &TestServer, id: &str, url: &str) {
        sqlx::query(
            "INSERT INTO download_sources (id, user_id, url, created_at)
             VALUES (?, 'alice', ?, '2026-01-01T00:00:00Z')",
        )
        .bind(id)
        .bind(url)
        .execute(&server.state.pool)
        .await
        .expect("a source");
    }

    async fn remaining(server: &TestServer) -> Vec<String> {
        sqlx::query_scalar("SELECT url FROM download_sources ORDER BY url")
            .fetch_all(&server.state.pool)
            .await
            .expect("the sources")
    }

    fn query(raw: &str) -> RemoveQuery {
        let uri: axum::http::Uri = format!("/?{raw}").parse().expect("a uri");
        Query::<RemoveQuery>::try_from_uri(&uri)
            .expect("the query")
            .0
    }

    /// What the launcher sends to remove one source.
    #[tokio::test]
    async fn the_launchers_single_remove_is_understood() {
        let server = TestServer::start().await;
        add_source(&server, "one", "https://a.example/s.json").await;
        add_source(&server, "two", "https://b.example/s.json").await;

        remove(
            State(server.state.clone()),
            server.user("alice"),
            Query(query("all=false&downloadSourceId=one")),
        )
        .await
        .expect("the delete");

        assert_eq!(remaining(&server).await, vec!["https://b.example/s.json"]);
    }

    /// What the launcher sends for "remove all".
    #[tokio::test]
    async fn the_launchers_remove_all_is_understood() {
        let server = TestServer::start().await;
        add_source(&server, "one", "https://a.example/s.json").await;
        add_source(&server, "two", "https://b.example/s.json").await;

        remove(
            State(server.state.clone()),
            server.user("alice"),
            Query(query("all=true")),
        )
        .await
        .expect("the delete");

        assert!(remaining(&server).await.is_empty());
    }

    /// The launcher knows a synced source by its official id, which the
    /// server never saw; it sends the url beside it, and that removes it.
    #[tokio::test]
    async fn an_unknown_id_with_a_url_removes_by_url() {
        let server = TestServer::start().await;
        add_source(&server, "uuid-1", "https://a.example/s.json").await;

        remove(
            State(server.state.clone()),
            server.user("alice"),
            Query(query(
                "all=false&downloadSourceId=AbCd1234&url=https%3A%2F%2Fa.example%2Fs.json",
            )),
        )
        .await
        .expect("the delete");

        assert!(remaining(&server).await.is_empty());
    }
}
