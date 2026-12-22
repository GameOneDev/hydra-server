//! Outbound webhooks.
//!
//! Every recorded event is offered to each enabled hook whose filters match.
//! Delivery happens on a detached task: a slow or dead endpoint must not hold
//! up the upload that triggered it, and a hook that keeps failing is disabled
//! rather than retried forever.

use crate::events::{Event, Severity};
use crate::state::AppState;
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::Row;

/// A hook that fails this many times in a row is switched off. Something is
/// wrong with the endpoint, and a self-hosted server should not spend the
/// rest of its life proving it.
const FAILURE_LIMIT: i64 = 20;

const TIMEOUT_SECONDS: u64 = 10;

/// One configured endpoint.
pub struct Webhook {
    pub id: String,
    pub label: String,
    pub url: String,
    pub format: String,
    pub secret: Option<String>,
    pub kinds: Vec<String>,
    pub min_severity: Severity,
}

fn from_row(row: &sqlx::sqlite::SqliteRow) -> Webhook {
    Webhook {
        id: row.get("id"),
        label: row.get("label"),
        url: row.get("url"),
        format: row.get("format"),
        secret: row.get("secret"),
        kinds: serde_json::from_str(&row.get::<String, _>("kinds")).unwrap_or_default(),
        min_severity: Severity::parse(&row.get::<String, _>("min_severity")),
    }
}

impl Webhook {
    /// Kinds are matched as prefixes, so `cloud_save.` catches every cloud
    /// save event and `admin.user.deleted` catches exactly one.
    fn matches(&self, event: &Event) -> bool {
        if event.severity < self.min_severity {
            return false;
        }
        self.kinds.is_empty()
            || self
                .kinds
                .iter()
                .any(|filter| event.kind.starts_with(filter.as_str()))
    }
}

/// The JSON body a `json` hook receives. Stable shape — someone will script
/// against it.
pub fn payload(state: &AppState, event: &Event, at: &str) -> Value {
    json!({
        "server": {
            "name": "hydra-server",
            "version": env!("CARGO_PKG_VERSION"),
            "publicUrl": state.config.public_url,
        },
        "event": {
            "at": at,
            "kind": event.kind,
            "severity": event.severity.as_str(),
            "actor": event.actor,
            "userId": event.user_id,
            "shop": event.shop,
            "objectId": event.object_id,
            "summary": event.summary,
            "detail": event.detail,
            "sizeBytes": event.size_bytes,
        },
    })
}

/// Chat services want a message, not a document.
fn body_for(format: &str, state: &AppState, event: &Event, at: &str) -> Value {
    let icon = match event.severity {
        Severity::Critical => "🔴",
        Severity::Warning => "🟠",
        Severity::Info => "🔵",
    };
    let text = format!("{icon} **{}** — {}", event.kind, event.summary);

    match format {
        /* The text carries whatever a launcher put in an event's title, so it
        must not be able to ping anyone: no mention in it is allowed to notify. */
        "discord" => json!({ "content": text, "allowed_mentions": { "parse": [] } }),
        "slack" => json!({ "text": text }),
        _ => payload(state, event, at),
    }
}

/// What to call a webhook where others can read it: its label, or the host it
/// goes to. The rest of a Discord or Slack address is what lets anyone post
/// there, so it stays out of the history, the log, and the other webhooks that
/// are sent both.
pub fn display_name(label: &str, url: &str) -> String {
    if !label.trim().is_empty() {
        return label.trim().to_string();
    }
    reqwest::Url::parse(url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
        .unwrap_or_else(|| "an unnamed address".to_string())
}

/// Why a delivery got no answer, without the address. reqwest's own message
/// says only that sending failed; the cause is at the end of the chain.
fn no_answer(err: &reqwest::Error) -> String {
    if err.is_timeout() {
        return format!("No answer within {TIMEOUT_SECONDS} seconds");
    }
    let mut cause: &dyn std::error::Error = err;
    while let Some(source) = cause.source() {
        cause = source;
    }
    if cause.is::<reqwest::Error>() {
        return "No answer".to_string();
    }
    format!("No answer: {cause}")
}

/// What an earlier version wrote about a webhook, with the host in place of the
/// address, or `None` if there is no address in it. `text` is the sentence
/// itself, or what a task that ran because of it gave as its reason, which has
/// the kind of the event in front.
fn without_address(text: &str) -> Option<String> {
    let (before, sentence) = text.split_at(text.find("Webhook ")?);
    /* "Webhook added: Sync for https://…" has a label, and is new. */
    let (what, url) = sentence.split_once(" for ")?;
    matches!(
        what,
        "Webhook added" | "Webhook updated" | "Webhook removed"
    )
    .then(|| format!("{before}{what}: {}", display_name("", url)))
}

/// Takes the addresses out of what earlier versions wrote to the history:
/// "Webhook added for https://…", the same sentence as the description when it
/// was too long for a title, the whole address in the detail, and the reason of
/// every task that ran because of such an event.
///
/// Run at startup and after a restore, not as a migration: a backup can only be
/// restored from the panel while its migrations match the server's, so a
/// migration would cost every backup there is for a change of a few texts.
pub async fn forget_addresses(pool: &sqlx::SqlitePool) -> sqlx::Result<()> {
    const KINDS: &str =
        "kind IN ('admin.webhook.created', 'admin.webhook.updated', 'admin.webhook.deleted')";

    rewrite(
        pool,
        &format!("SELECT id, summary FROM events WHERE {KINDS} AND summary LIKE 'Webhook % for %'"),
        "UPDATE events SET summary = ?1 WHERE id = ?2",
    )
    .await?;
    rewrite(
        pool,
        &format!(
            "SELECT id, json_extract(detail, '$.description') FROM events
             WHERE {KINDS} AND CASE WHEN json_valid(detail)
                                    THEN json_extract(detail, '$.description')
                                         LIKE 'Webhook % for %' ELSE 0 END"
        ),
        "UPDATE events SET summary = ?1, detail = json_remove(detail, '$.description')
         WHERE id = ?2",
    )
    .await?;

    sqlx::query(&format!(
        "UPDATE events SET detail = json_remove(detail, '$.url')
         WHERE {KINDS} AND CASE WHEN json_valid(detail)
                                THEN json_type(detail, '$.url') IS NOT NULL ELSE 0 END"
    ))
    .execute(pool)
    .await?;

    rewrite(
        pool,
        "SELECT id, reason FROM scheduled_task_runs
         WHERE reason LIKE 'admin.webhook.%Webhook % for %'",
        "UPDATE scheduled_task_runs SET reason = ?1 WHERE id = ?2",
    )
    .await?;
    rewrite(
        pool,
        "SELECT id, json_extract(detail, '$.reason') FROM events
         WHERE kind LIKE 'system.task.%'
           AND CASE WHEN json_valid(detail)
                    THEN json_extract(detail, '$.reason')
                         LIKE 'admin.webhook.%Webhook % for %' ELSE 0 END",
        "UPDATE events SET detail = json_set(detail, '$.reason', ?1) WHERE id = ?2",
    )
    .await
}

/// Runs `update` on every row of `select` that has an address in its text.
async fn rewrite(pool: &sqlx::SqlitePool, select: &str, update: &str) -> sqlx::Result<()> {
    let rows: Vec<(i64, String)> = sqlx::query_as(select).fetch_all(pool).await?;
    for (id, text) in rows {
        if let Some(clean) = without_address(&text) {
            sqlx::query(update)
                .bind(clean)
                .bind(id)
                .execute(pool)
                .await?;
        }
    }
    Ok(())
}

fn sign(secret: &str, body: &str) -> String {
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC accepts keys of any length");
    mac.update(body.as_bytes());
    format!("sha256={}", hex::encode(mac.finalize().into_bytes()))
}

/// Offers an event to every matching hook, on a detached task.
pub async fn dispatch(state: &AppState, event: &Event, at: &str) {
    let rows = sqlx::query("SELECT * FROM webhooks WHERE enabled = 1")
        .fetch_all(&state.pool)
        .await;

    let Ok(rows) = rows else {
        return;
    };

    let hooks: Vec<Webhook> = rows
        .iter()
        .map(from_row)
        .filter(|hook| hook.matches(event))
        .collect();

    if hooks.is_empty() {
        return;
    }

    /* Bodies are rendered here, while the event is still borrowed; the task
    below only needs the finished strings. */
    let deliveries: Vec<(Webhook, String)> = hooks
        .into_iter()
        .map(|hook| {
            let body = body_for(&hook.format, state, event, at).to_string();
            (hook, body)
        })
        .collect();

    let state = state.clone();
    tokio::spawn(async move {
        for (hook, body) in deliveries {
            deliver(&state, &hook, body).await;
        }
    });
}

async fn deliver(state: &AppState, hook: &Webhook, body: String) {
    let mut request = state
        .http
        .post(&hook.url)
        .timeout(std::time::Duration::from_secs(TIMEOUT_SECONDS))
        .header("content-type", "application/json")
        .header(
            "user-agent",
            concat!("hydra-server/", env!("CARGO_PKG_VERSION")),
        );

    if let Some(secret) = &hook.secret {
        request = request.header("x-hydra-signature", sign(secret, &body));
    }

    let outcome = match request.body(body).send().await {
        Ok(response) if response.status().is_success() => Ok(response.status().as_u16()),
        Ok(response) => Err(format!("HTTP {}", response.status())),
        Err(err) => Err(no_answer(&err)),
    };

    let now = chrono::Utc::now().to_rfc3339();
    let query = match outcome {
        Ok(status) => sqlx::query(
            "UPDATE webhooks
             SET last_delivery_at = ?, last_status = ?, last_error = NULL,
                 delivered_count = delivered_count + 1, failure_count = 0
             WHERE id = ?",
        )
        .bind(&now)
        .bind(status.to_string())
        .bind(&hook.id),
        Err(error) => {
            tracing::warn!(
                "webhook {} failed: {error}",
                display_name(&hook.label, &hook.url)
            );
            sqlx::query(
                "UPDATE webhooks
                 SET last_delivery_at = ?, last_status = 'failed', last_error = ?,
                     failure_count = failure_count + 1,
                     enabled = CASE WHEN failure_count + 1 >= ? THEN 0 ELSE enabled END
                 WHERE id = ?",
            )
            .bind(&now)
            .bind(error)
            .bind(FAILURE_LIMIT)
            .bind(&hook.id)
        }
    };

    if let Err(err) = query.execute(&state.pool).await {
        tracing::warn!("failed to record webhook delivery: {err}");
    }
}

/// Sends a synthetic event to one hook and reports what happened, so the
/// panel's "Test" button answers the only question that matters: does this
/// URL actually accept what we send it.
pub async fn test(state: &AppState, id: &str) -> Result<Value, String> {
    let row = sqlx::query("SELECT * FROM webhooks WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await
        .map_err(|err| err.to_string())?
        .ok_or_else(|| "webhook not found".to_string())?;

    let hook = from_row(&row);
    let at = chrono::Utc::now().to_rfc3339();
    let event = Event::system("system.webhook_test", "Test delivery from the admin panel");
    let body = body_for(&hook.format, state, &event, &at).to_string();

    let mut request = state
        .http
        .post(&hook.url)
        .timeout(std::time::Duration::from_secs(TIMEOUT_SECONDS))
        .header("content-type", "application/json");
    if let Some(secret) = &hook.secret {
        request = request.header("x-hydra-signature", sign(secret, &body));
    }

    let started = std::time::Instant::now();
    let result = request.body(body).send().await;
    let elapsed = started.elapsed().as_millis() as i64;
    let now = chrono::Utc::now().to_rfc3339();

    match result {
        Ok(response) => {
            let status = response.status();
            let ok = status.is_success();
            let _ = sqlx::query(
                /* A webhook that gave up keeps its count until it is switched
                on again: the count is how the panel knows that it gave up
                and wasn't switched off by hand. */
                "UPDATE webhooks SET last_delivery_at = ?, last_status = ?, last_error = ?,
                    failure_count = CASE WHEN NOT ? THEN failure_count + 1
                                         WHEN enabled = 1 THEN 0
                                         ELSE failure_count END
                 WHERE id = ?",
            )
            .bind(&now)
            .bind(status.as_u16().to_string())
            .bind(if ok {
                None
            } else {
                Some(format!("HTTP {status}"))
            })
            .bind(ok)
            .bind(id)
            .execute(&state.pool)
            .await;

            Ok(json!({
                "ok": ok,
                "status": status.as_u16(),
                "elapsedMs": elapsed,
            }))
        }
        Err(err) => {
            let error = no_answer(&err);
            let _ = sqlx::query(
                "UPDATE webhooks SET last_delivery_at = ?, last_status = 'failed',
                    last_error = ?, failure_count = failure_count + 1 WHERE id = ?",
            )
            .bind(&now)
            .bind(&error)
            .bind(id)
            .execute(&state.pool)
            .await;

            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hook(kinds: &[&str], min: Severity) -> Webhook {
        Webhook {
            id: "id".into(),
            label: String::new(),
            url: "http://example.test".into(),
            format: "json".into(),
            secret: None,
            kinds: kinds.iter().map(|kind| (*kind).to_string()).collect(),
            min_severity: min,
        }
    }

    /// Whoever has a Discord or Slack address can post there.
    #[test]
    fn a_webhook_is_named_without_its_address() {
        let url = "https://discord.com/api/webhooks/1/token";
        assert_eq!(display_name("Alerts", url), "Alerts");
        assert_eq!(display_name(" ", url), "discord.com");
        assert_eq!(display_name("", "not a url"), "an unnamed address");
    }

    #[tokio::test]
    async fn a_failed_delivery_says_why_and_not_where() {
        let err = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .post("http://127.0.0.1:1/token")
            .send()
            .await
            .expect_err("nothing listens there");
        let text = no_answer(&err);
        assert!(text.starts_with("No answer: "), "{text}");
        assert!(!text.contains("token"), "{text}");
    }

    #[tokio::test]
    async fn old_history_loses_the_addresses_and_nothing_else() {
        let server = crate::testing::TestServer::start().await;
        let url = "https://discord.com/api/webhooks/1/token";
        let old = format!(r#"{{"id":"w","url":"{url}","format":"discord"}}"#);
        for (id, kind, summary, detail) in [
            (
                1,
                "created",
                format!("Webhook added for {url}"),
                Some(old.as_str()),
            ),
            (2, "updated", format!("Webhook updated for {url}"), None),
            (
                3,
                "deleted",
                format!("Webhook removed for {url}"),
                Some("not json"),
            ),
            (
                4,
                "created",
                "Webhook added: Mine".into(),
                Some(r#"{"id":"w"}"#),
            ),
            (5, "updated", "Webhook updated: Alerts for ops".into(), None),
        ] {
            sqlx::query(
                "INSERT INTO events (id, at, kind, category, summary, detail)
                 VALUES (?, '2026', ?, 'admin', ?, ?)",
            )
            .bind(id)
            .bind(format!("admin.webhook.{kind}"))
            .bind(summary)
            .bind(detail)
            .execute(&server.state.pool)
            .await
            .expect("an event");
        }

        /* Twice, as two startups would. */
        for _ in 0..2 {
            forget_addresses(&server.state.pool)
                .await
                .expect("the clean-up");
        }

        let rows: Vec<(String, Option<String>)> =
            sqlx::query_as("SELECT summary, detail FROM events ORDER BY id")
                .fetch_all(&server.state.pool)
                .await
                .expect("the history");
        let rows: Vec<(&str, Option<&str>)> = rows
            .iter()
            .map(|(summary, detail)| (summary.as_str(), detail.as_deref()))
            .collect();
        assert_eq!(
            rows,
            [
                (
                    "Webhook added: discord.com",
                    Some(r#"{"id":"w","format":"discord"}"#)
                ),
                ("Webhook updated: discord.com", None),
                ("Webhook removed: discord.com", Some("not json")),
                ("Webhook added: Mine", Some(r#"{"id":"w"}"#)),
                ("Webhook updated: Alerts for ops", None),
            ]
        );
    }

    /// An address that is too long for a title went on in the description, and
    /// the reason of a task that waited for such an event had the title in it.
    #[tokio::test]
    async fn a_long_address_leaves_the_description_and_the_reasons_too() {
        let server = crate::testing::TestServer::start().await;
        let token = "t".repeat(68);
        let url = format!("https://discord.com/api/webhooks/1234567890123456789/{token}");
        assert!(url.len() > 120, "as long as Discord's are");

        let long = format!("Webhook updated for {url}");
        let cut = format!("{}…", long.chars().take(139).collect::<String>());
        let described = json!({ "id": "w", "description": long }).to_string();
        let reason = format!("admin.webhook.updated: {cut}");
        let task = json!({ "task": "backup", "reason": reason }).to_string();
        let other = json!({ "task": "backup", "reason": "every day at 03:00 UTC" }).to_string();
        let labelled = "Webhook updated: Webhook added for the ops channel";

        for (id, kind, summary, detail) in [
            (1, "admin.webhook.updated", cut.as_str(), &described),
            /* Cleaned by the version that only looked at the title. */
            (
                2,
                "admin.webhook.updated",
                "Webhook updated: discord.com",
                &described,
            ),
            (
                3,
                "system.task.ran",
                "Back up the database: Saved a backup",
                &task,
            ),
            (
                4,
                "system.task.failed",
                "Back up the database failed",
                &task,
            ),
            (5, "system.task.ran", "Back up the database: Done", &other),
            (
                6,
                "admin.webhook.updated",
                labelled,
                &json!({ "id": "w", "description": labelled }).to_string(),
            ),
        ] {
            sqlx::query(
                "INSERT INTO events (id, at, kind, category, summary, detail)
                 VALUES (?, '2026', ?, 'admin', ?, ?)",
            )
            .bind(id)
            .bind(kind)
            .bind(summary)
            .bind(detail)
            .execute(&server.state.pool)
            .await
            .expect("an event");
        }
        for reason in [
            reason.as_str(),
            &format!("admin.webhook.deleted — Webhook removed for {url}"),
            "admin.webhook.updated: Webhook updated: Mine",
            "every day at 03:00 UTC",
        ] {
            sqlx::query(
                "INSERT INTO scheduled_task_runs
                    (task_id, trigger, reason, started_at, finished_at, duration_ms, status,
                     summary, detail)
                 VALUES ('backup', 'event', ?, '2026', '2026', 1, 'ok', 'Done', '{}')",
            )
            .bind(reason)
            .execute(&server.state.pool)
            .await
            .expect("a run");
        }

        for _ in 0..2 {
            forget_addresses(&server.state.pool)
                .await
                .expect("the clean-up");
        }

        let events: Vec<(String, String)> =
            sqlx::query_as("SELECT summary, detail FROM events ORDER BY id")
                .fetch_all(&server.state.pool)
                .await
                .expect("the history");
        let runs: Vec<String> =
            sqlx::query_scalar("SELECT reason FROM scheduled_task_runs ORDER BY id")
                .fetch_all(&server.state.pool)
                .await
                .expect("the runs");
        for text in events.iter().flat_map(|(a, b)| [a, b]).chain(&runs) {
            assert!(!text.contains("api/webhooks"), "{text}");
            assert!(!text.contains("tttt"), "{text}");
        }

        for (summary, detail) in &events[..2] {
            assert_eq!(summary, "Webhook updated: discord.com");
            assert_eq!(detail, r#"{"id":"w"}"#);
        }
        for (_, detail) in &events[2..4] {
            let detail: Value = serde_json::from_str(detail).expect("still JSON");
            assert_eq!(detail["task"], "backup");
            assert_eq!(
                detail["reason"],
                "admin.webhook.updated: Webhook updated: discord.com"
            );
        }
        assert_eq!(events[4].1, other);
        assert_eq!(events[5].0, labelled);
        assert!(events[5].1.contains(labelled), "{}", events[5].1);
        assert_eq!(
            runs,
            [
                "admin.webhook.updated: Webhook updated: discord.com",
                "admin.webhook.deleted — Webhook removed: discord.com",
                "admin.webhook.updated: Webhook updated: Mine",
                "every day at 03:00 UTC",
            ]
        );
    }

    /// The panel tells a webhook that gave up from one that was switched off
    /// by its count, so a passing test must not wipe it.
    #[tokio::test]
    async fn a_test_resets_the_count_only_of_a_webhook_that_is_on() {
        let mut server = crate::testing::TestServer::start().await;
        server.state.http = reqwest::Client::builder().no_proxy().build().unwrap();

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = axum::Router::new()
            .route("/ok", axum::routing::post(|| async { "" }))
            .route(
                "/no",
                axum::routing::post(|| async { axum::http::StatusCode::BAD_GATEWAY }),
            );
        let receiver = tokio::spawn(async move { axum::serve(listener, app).await });

        for (id, path, enabled, expected) in [
            ("on", "ok", 1, 0),
            ("on-failing", "no", 1, 6),
            ("off", "ok", 0, 5),
            ("off-failing", "no", 0, 6),
        ] {
            server
                .execute(&format!(
                    "INSERT INTO webhooks (id, label, url, format, kinds, min_severity, enabled,
                                           failure_count, created_at)
                     VALUES ('{id}', '', 'http://{address}/{path}', 'json', '[]', 'info',
                             {enabled}, 5, '2026')"
                ))
                .await;
            let answer = test(&server.state, id).await.expect("an answer");
            assert_eq!(answer["ok"], path == "ok", "{id}");
            let count: i64 = server
                .scalar(&format!(
                    "SELECT failure_count FROM webhooks WHERE id = '{id}'"
                ))
                .await;
            assert_eq!(count, expected, "{id}");
        }
        receiver.abort();
    }

    #[test]
    fn no_filters_means_everything() {
        let event = Event::system("system.started", "up");
        assert!(hook(&[], Severity::Info).matches(&event));
    }

    #[test]
    fn kinds_match_as_prefixes() {
        let commit = Event::sync("cloud_save.committed", "u", "synced");
        let deleted = Event::admin("admin.user.deleted", "gone");

        assert!(hook(&["cloud_save."], Severity::Info).matches(&commit));
        assert!(!hook(&["cloud_save."], Severity::Info).matches(&deleted));
        assert!(hook(&["admin.user.deleted"], Severity::Info).matches(&deleted));
        assert!(hook(&["backup.", "admin."], Severity::Info).matches(&deleted));
    }

    #[test]
    fn severity_is_a_floor_not_a_match() {
        let info = Event::system("system.gc", "collected");
        let critical = Event::system("system.integrity", "missing bytes").critical();

        assert!(!hook(&[], Severity::Warning).matches(&info));
        assert!(hook(&[], Severity::Warning).matches(&critical));
        assert!(hook(&[], Severity::Info).matches(&critical));
    }

    /// The signature is what lets a receiver trust the body; pin the exact
    /// construction so a refactor can't quietly change it.
    #[test]
    fn signature_is_hex_hmac_sha256_of_the_body() {
        assert_eq!(
            sign("secret", "{}"),
            "sha256=77325902caca812dc259733aacd046b73817372c777b8d95b402647474516e13"
        );
    }

    #[tokio::test]
    async fn a_discord_message_cannot_ping_anyone_whatever_the_title_says() {
        let server = crate::testing::TestServer::start().await;
        let event = Event::sync(
            "hd_screenshot.upload_refused",
            "alice",
            "Refused: \"@everyone\"",
        );

        let body = body_for("discord", &server.state, &event, "now");

        assert_eq!(body["allowed_mentions"]["parse"], json!([]));
        assert!(body["content"]
            .as_str()
            .expect("text")
            .contains("@everyone"));
    }
}
