//! Admin authentication: a shared password, admin accounts, one signed cookie.
//!
//! Two ways in, one session:
//!
//! * **Password.** `HYDRA_ADMIN_PASSWORD` is the whole credential; the session
//!   carries no identity and the history records its actions as `admin`.
//! * **Launcher.** A Hydra account listed in `HYDRA_ADMIN_USERS` (or added on
//!   the Settings screen) asks `/profile/server-admin/session` with its
//!   launcher token for a one-time link, and the launcher's webview opens it.
//!   The session carries the account's id, the history records `user:{id}`,
//!   and every request checks the account is still an admin and not blocked,
//!   so taking someone off the list ends their session on their next click.
//!
//! Either way the session is a short-lived JWT in an HttpOnly cookie.

use crate::auth::CurrentUser;
use crate::client_ip::Peer;
use crate::error::{ApiError, ApiResult};
use crate::events::Event;
use crate::ratelimit;
use crate::state::AppState;
use axum::extract::{FromRequestParts, Path, State};
use axum::http::{header, request::Parts, HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use jsonwebtoken::{decode, encode, Algorithm, DecodingKey, EncodingKey, Header, Validation};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;

const SESSION_TTL_SECONDS: i64 = 60 * 60 * 12;
const COOKIE_NAME: &str = "hydra_admin";
/// Lockout bucket, kept separate from the portal's. Only wrong passwords
/// count: an account that is simply not an admin is not guessing anything,
/// and counting it would let any user lock the operator out.
const SCOPE: &str = "admin";
/// How long a launcher link stays usable. The launcher opens it at once.
const LINK_TTL_SECONDS: i64 = 60;
/// Random bytes in a link code: 256 bits, so it needs no signature.
const LINK_CODE_BYTES: usize = 32;
/// A non-admin asking for a link is recorded at most this often per account.
const DENIED_EVENT_GAP_SECONDS: i64 = 10 * 60;

const DISABLED: &str =
    "admin panel disabled — set HYDRA_ADMIN_PASSWORD, or HYDRA_ADMIN_USERS to open it from Hydra";

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/admin/api/login", get(login_options).post(login))
        .route("/admin/api/logout", post(logout))
        .route("/admin/api/session", get(session))
        .route("/admin/auth/{code}", get(link_sign_in))
        .route("/profile/server-admin", get(launcher_status))
        .route("/profile/server-admin/session", post(launcher_link))
}

#[derive(Serialize, Deserialize)]
struct AdminClaims {
    typ: String,
    exp: i64,
    /// The admin account's official id; absent for a password session (and
    /// in every cookie issued before accounts existed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sub: Option<String>,
    /// The account's session generation when this was issued (see
    /// [`end_sessions`]); the cookie works only while it is still current.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    gen: Option<i64>,
}

/// One-time launcher links waiting to be opened: code -> account and expiry.
/// Memory only — a restart just means opening the panel again.
#[derive(Default)]
pub struct AdminLinks {
    links: std::sync::Mutex<HashMap<String, PendingLink>>,
    /// When `auth.admin.denied` was last recorded for each account, so a
    /// non-admin looping on the endpoint can't flood the history and alerts.
    denied: std::sync::Mutex<HashMap<String, i64>>,
}

struct PendingLink {
    user_id: String,
    expires_at: i64,
}

impl AdminLinks {
    fn issue(&self, user_id: &str) -> String {
        let mut bytes = [0u8; LINK_CODE_BYTES];
        rand::thread_rng().fill_bytes(&mut bytes);
        let code = hex::encode(bytes);

        let now = Utc::now().timestamp();
        let mut links = self
            .links
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        links.retain(|_, link| link.expires_at > now);
        links.insert(
            code.clone(),
            PendingLink {
                user_id: user_id.to_string(),
                expires_at: now + LINK_TTL_SECONDS,
            },
        );
        code
    }

    /// The account a code was issued to, if it is still good. A code works
    /// once: it is gone after this whatever the answer.
    fn redeem(&self, code: &str) -> Option<String> {
        let now = Utc::now().timestamp();
        let mut links = self
            .links
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let link = links.remove(code);
        links.retain(|_, link| link.expires_at > now);
        link.filter(|link| link.expires_at > now)
            .map(|link| link.user_id)
    }

    /// Whether a refusal for `user_id` should be recorded now: at most once
    /// per [`DENIED_EVENT_GAP_SECONDS`] per account. The 403 is sent every time.
    fn should_record_denial(&self, user_id: &str) -> bool {
        let now = Utc::now().timestamp();
        let mut denied = self
            .denied
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        denied.retain(|_, at| now - *at < DENIED_EVENT_GAP_SECONDS);
        if denied.contains_key(user_id) {
            return false;
        }
        denied.insert(user_id.to_string(), now);
        true
    }

    #[cfg(test)]
    fn expire_all(&self) {
        let mut links = self.links.lock().unwrap();
        for link in links.values_mut() {
            link.expires_at = 0;
        }
    }
}

/// The Hydra account behind a launcher session, as the users table has it.
#[derive(Clone, Debug)]
pub struct AdminAccount {
    pub id: String,
    pub display_name: String,
    pub username: Option<String>,
    pub profile_image_url: Option<String>,
}

/// Extractor guarding every admin endpoint with the session cookie.
pub struct AdminSession {
    /// When the current session expires, so the panel can warn before it does.
    pub expires_at: i64,
    /// Who is signed in: an admin account, or `None` for the shared password.
    pub account: Option<AdminAccount>,
}

impl AdminSession {
    /// The `actor` the history records for this session's actions.
    pub fn actor(&self) -> String {
        match &self.account {
            Some(account) => format!("user:{}", account.id),
            None => "admin".to_string(),
        }
    }

    pub fn method(&self) -> &'static str {
        if self.account.is_some() {
            "launcher"
        } else {
            "password"
        }
    }

    /// A password session, for tests that call handlers directly.
    #[cfg(test)]
    pub fn for_test() -> Self {
        Self {
            expires_at: i64::MAX,
            account: None,
        }
    }
}

fn cookie_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok())
        .and_then(|cookies| {
            cookies.split(';').find_map(|cookie| {
                cookie
                    .trim()
                    .strip_prefix(&format!("{COOKIE_NAME}="))
                    .map(str::to_string)
            })
        })
        .filter(|token| !token.is_empty())
}

fn decode_claims(state: &AppState, token: &str) -> Option<AdminClaims> {
    decode::<AdminClaims>(
        token,
        &DecodingKey::from_secret(state.config.secret.as_bytes()),
        &Validation::new(Algorithm::HS256),
    )
    .ok()
    .map(|data| data.claims)
    .filter(|claims| claims.typ == "admin")
}

fn password_enabled(state: &AppState) -> bool {
    !state.config.admin_password.is_empty()
}

/// The account behind `id` if it may use the panel right now (still an
/// admin, still on this server, not blocked), with its current session
/// generation.
async fn active_admin(state: &AppState, id: &str) -> ApiResult<Option<(AdminAccount, i64)>> {
    if !state.settings.read().await.is_admin(id) {
        return Ok(None);
    }

    /// display_name, username, profile_image_url, is_blocked, generation.
    type AdminRow = (String, Option<String>, Option<String>, bool, i64);
    let row: Option<AdminRow> = sqlx::query_as(
        "SELECT u.display_name, u.username, u.profile_image_url, u.is_blocked,
                COALESCE(g.generation, 0)
         FROM users u
         LEFT JOIN admin_session_generations g ON g.user_id = u.id
         WHERE u.id = ?",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;

    Ok(row.filter(|(_, _, _, blocked, _)| !blocked).map(
        |(display_name, username, profile_image_url, _, generation)| {
            (
                AdminAccount {
                    id: id.to_string(),
                    display_name,
                    username,
                    profile_image_url,
                },
                generation,
            )
        },
    ))
}

/// Ends every admin session `ids` hold, for good: the cookies they were
/// issued stop working even if the account becomes an admin again. Called
/// whenever an account loses admin access — taken off the list, blocked,
/// deleted.
pub async fn end_sessions(state: &AppState, ids: &[&str]) -> ApiResult<()> {
    for id in ids {
        sqlx::query(
            "INSERT INTO admin_session_generations (user_id, generation) VALUES (?, 1)
             ON CONFLICT(user_id) DO UPDATE SET generation = generation + 1",
        )
        .bind(id)
        .execute(&state.pool)
        .await?;
    }
    Ok(())
}

/// [`end_sessions`] for a cookie just refused because its account lost
/// access some other way (the environment list changed, the row was edited
/// by hand). Only bumps from the cookie's own generation, so repeated
/// requests with it don't keep writing.
async fn end_refused_session(state: &AppState, id: &str, generation: i64) {
    let result = sqlx::query(
        "INSERT INTO admin_session_generations (user_id, generation) VALUES (?, ?)
         ON CONFLICT(user_id) DO UPDATE SET generation = generation + 1
         WHERE generation = ?",
    )
    .bind(id)
    .bind(generation + 1)
    .bind(generation)
    .execute(&state.pool)
    .await;
    if let Err(err) = result {
        tracing::warn!("failed to end the admin sessions of {id}: {err}");
    }
}

impl FromRequestParts<AppState> for AdminSession {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if !password_enabled(state) && !state.settings.read().await.has_admins() {
            return Err(ApiError::forbidden(DISABLED));
        }

        let token = cookie_token(&parts.headers)
            .ok_or_else(|| ApiError::unauthorized("admin login required"))?;
        let claims = decode_claims(state, &token)
            .ok_or_else(|| ApiError::unauthorized("admin session expired"))?;

        let Some(id) = claims.sub else {
            /* Switching the password off ends the sessions it opened. */
            if !password_enabled(state) {
                return Err(ApiError::unauthorized("password sign-in is off"));
            }
            return Ok(AdminSession {
                expires_at: claims.exp,
                account: None,
            });
        };

        /* Checked on every request, not only at sign-in: an account taken
        off the admin list, blocked or deleted is out on its next click. 401,
        so the panel shows its session-ended screen. The generation makes
        that final: the same cookie stays dead if access comes back. */
        let issued = claims.gen.unwrap_or(0);
        let account = match active_admin(state, &id).await? {
            Some((account, current)) if current == issued => account,
            Some(_) => return Err(ApiError::unauthorized("this admin session has ended")),
            None => {
                end_refused_session(state, &id, issued).await;
                return Err(ApiError::unauthorized(
                    "this account is no longer an admin here",
                ));
            }
        };

        Ok(AdminSession {
            expires_at: claims.exp,
            account: Some(account),
        })
    }
}

/// A signed session cookie for the password (`sub` = None) or an account and
/// its current session generation.
fn issue_session(state: &AppState, sub: Option<(&str, i64)>) -> ApiResult<(String, i64)> {
    let expires_at = Utc::now().timestamp() + SESSION_TTL_SECONDS;
    let token = encode(
        &Header::default(),
        &AdminClaims {
            typ: "admin".to_string(),
            exp: expires_at,
            sub: sub.map(|(id, _)| id.to_string()),
            gen: sub.map(|(_, generation)| generation),
        },
        &EncodingKey::from_secret(state.config.secret.as_bytes()),
    )
    .map_err(|_| ApiError::internal("failed to create session"))?;

    let cookie = format!(
        "{COOKIE_NAME}={token}; HttpOnly; Path=/; Max-Age={SESSION_TTL_SECONDS}; SameSite=Strict"
    );
    Ok((cookie, expires_at))
}

/// GET /admin/api/login — which ways in this server offers, for the sign-in
/// screen. Says nothing about who the admins are.
async fn login_options(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "password": password_enabled(&state),
        "launcher": state.settings.read().await.has_admins(),
    }))
}

#[derive(Deserialize)]
struct LoginRequest {
    password: String,
}

async fn login(
    State(state): State<AppState>,
    Peer(peer): Peer,
    headers: HeaderMap,
    Json(payload): Json<LoginRequest>,
) -> ApiResult<Response> {
    if !password_enabled(&state) {
        return Err(ApiError::forbidden(
            "password sign-in is off on this server — open the admin panel from Hydra with an admin account",
        ));
    }

    /* One shared password guards everything here, so an attacker with
    unlimited guesses eventually wins. Lock the address out first. */
    let ip = crate::client_ip::of(&state.config, &headers, peer);
    ratelimit::check(&state, SCOPE, &ip).await?;

    /* constant-time-ish comparison to avoid trivially timing the password */
    let expected = state.config.admin_password.as_bytes();
    let given = payload.password.as_bytes();
    let matches = expected.len() == given.len()
        && expected
            .iter()
            .zip(given)
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            == 0;

    if !matches {
        state
            .metrics
            .login_failures
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);

        let (failures, locked) = ratelimit::record_failure(&state, SCOPE, &ip).await;

        crate::events::record(
            &state,
            Event::auth("auth.admin.failed", "Failed admin sign-in")
                .actor("anonymous")
                .ip(Some(ip.clone()))
                .detail(json!({ "failures": failures, "lockedOut": locked.is_some() }))
                .warning(),
        )
        .await;

        if locked.is_some() {
            crate::events::record(
                &state,
                Event::auth(
                    "auth.admin.locked",
                    format!("Admin sign-in locked out for {ip}"),
                )
                .actor("anonymous")
                .ip(Some(ip.clone()))
                .detail(json!({ "minutes": state.config.login_lockout_minutes }))
                .critical(),
            )
            .await;

            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "too many failed attempts — try again later",
            ));
        }

        return Err(ApiError::unauthorized("wrong password"));
    }

    ratelimit::record_success(&state, SCOPE, &ip).await;
    crate::events::record(
        &state,
        Event::auth("auth.admin.login", "Admin signed in")
            .actor("admin")
            .ip(Some(ip))
            .detail(json!({ "method": "password" })),
    )
    .await;

    let (cookie, expires_at) = issue_session(&state, None)?;

    Ok((
        [(header::SET_COOKIE, cookie)],
        Json(json!({ "ok": true, "expiresAt": expires_at })),
    )
        .into_response())
}

/// POST /admin/api/logout — clears the cookie, and records who left when the
/// cookie was a real session.
async fn logout(State(state): State<AppState>, Peer(peer): Peer, headers: HeaderMap) -> Response {
    if let Some(claims) = cookie_token(&headers).and_then(|token| decode_claims(&state, &token)) {
        let ip = crate::client_ip::of(&state.config, &headers, peer);
        let event = match &claims.sub {
            Some(id) => Event::auth("auth.admin.logout", "Admin signed out")
                .actor(format!("user:{id}"))
                .about(id)
                .detail(json!({ "method": "launcher" })),
            None => Event::auth("auth.admin.logout", "Admin signed out")
                .actor("admin")
                .detail(json!({ "method": "password" })),
        };
        crate::events::record(&state, event.ip(Some(ip))).await;
    }

    let cookie = format!("{COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Strict");
    ([(header::SET_COOKIE, cookie)], Json(json!({ "ok": true }))).into_response()
}

/// GET /admin/api/session — the panel's boot probe: is this browser signed in,
/// as whom, how, and for how much longer.
async fn session(admin: AdminSession) -> ApiResult<Json<Value>> {
    Ok(Json(json!({
        "authenticated": true,
        "expiresAt": admin.expires_at,
        "version": env!("CARGO_PKG_VERSION"),
        "method": admin.method(),
        "user": admin.account.as_ref().map(|account| json!({
            "id": account.id,
            "displayName": account.display_name,
            "username": account.username,
            "profileImageUrl": account.profile_image_url,
        })),
    })))
}

/// GET /profile/server-admin — whether the launcher's account is an admin
/// here, so it knows whether to offer the panel at all.
async fn launcher_status(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
) -> Json<Value> {
    let admin = state.settings.read().await.is_admin(&user.id);
    Json(json!({ "admin": admin }))
}

/// POST /profile/server-admin/session — trades the launcher's token for a
/// one-time link its webview opens. The token itself never goes in a URL.
async fn launcher_link(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Peer(peer): Peer,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    if !state.settings.read().await.is_admin(&user.id) {
        /* Recorded, but not counted against the password lockout: this
        account proved who it is and is not guessing anything. Recorded
        once per account every few minutes, so looping on it can't fill the
        history or set off warning webhooks over and over. */
        if state.admin_links.should_record_denial(&user.id) {
            crate::events::record(
                &state,
                Event::auth(
                    "auth.admin.denied",
                    format!(
                        "{} tried to open the admin panel without being an admin",
                        user.display_name
                    ),
                )
                .actor(format!("user:{}", user.id))
                .about(&user.id)
                .ip(Some(crate::client_ip::of(&state.config, &headers, peer)))
                .warning(),
            )
            .await;
        }

        return Err(ApiError::forbidden(
            "this account is not an admin on this server",
        ));
    }

    let code = state.admin_links.issue(&user.id);
    tracing::debug!("admin panel link issued for user {}", user.id);

    Ok(Json(json!({
        "path": format!("/admin/auth/{code}"),
        "expiresInSeconds": LINK_TTL_SECONDS,
    })))
}

/// GET /admin/auth/{code} — what the launcher's webview opens: signs the
/// account in and lands on the panel, or explains that the link is spent.
async fn link_sign_in(
    State(state): State<AppState>,
    Path(code): Path<String>,
    Peer(peer): Peer,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let Some(id) = state.admin_links.redeem(&code) else {
        return Ok(link_gone("This link has expired or was already used."));
    };

    let Some((account, generation)) = active_admin(&state, &id).await? else {
        return Ok(link_gone(
            "This account can no longer open the admin panel.",
        ));
    };

    let (cookie, _) = issue_session(&state, Some((&account.id, generation)))?;

    crate::events::record(
        &state,
        Event::auth(
            "auth.admin.login",
            format!("{} opened the admin panel from Hydra", account.display_name),
        )
        .actor(format!("user:{}", account.id))
        .about(&account.id)
        .ip(Some(crate::client_ip::of(&state.config, &headers, peer)))
        .detail(json!({ "method": "launcher" })),
    )
    .await;

    Ok((
        [
            (header::SET_COOKIE, cookie),
            (header::CACHE_CONTROL, "no-store".to_string()),
            (header::REFERRER_POLICY, "no-referrer".to_string()),
        ],
        Redirect::to("/admin"),
    )
        .into_response())
}

/// The page a spent link lands on. Self-contained: nothing else on this
/// server is reachable without a session.
fn link_gone(reason: &str) -> Response {
    let page = format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Admin link expired</title>
<style>
  body {{ margin: 0; min-height: 100vh; display: grid; place-items: center;
         font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
         background: #0f1115; color: #e6e8ee; }}
  main {{ max-width: 420px; padding: 32px; text-align: center; }}
  h1 {{ font-size: 20px; margin: 0 0 8px; }}
  p {{ color: #a3a9b7; margin: 0 0 8px; }}
</style>
</head>
<body>
<main>
  <h1>Admin link expired</h1>
  <p>{reason}</p>
  <p>Reopen the admin panel from Hydra.</p>
</main>
</body>
</html>
"#
    );

    (
        StatusCode::GONE,
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
        Html(page),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{CachedUser, RuntimeSettings};
    use crate::testing::TestServer;
    use reqwest::StatusCode as Status;
    use std::sync::Arc;

    /// alice's and bob's launcher tokens.
    const ALICE: &str = "alice-launcher-token";
    const BOB: &str = "bob-launcher-token";

    /// A server where alice is an admin added from the panel and bob is a
    /// plain user. `password` switches password sign-in on.
    async fn server(password: Option<&str>) -> TestServer {
        let mut server = TestServer::start().await;
        if let Some(password) = password {
            let mut config = (*server.state.config).clone();
            config.admin_password = password.to_string();
            server.state.config = Arc::new(config);
        }

        server.add_user("bob").await;
        cache_tokens(&server).await;
        /* Saved the way the Settings screen saves it, so a later save that
        reloads the settings from the database keeps it. */
        crate::settings::set(&server.state.pool, crate::settings::ADMIN_USERS, "alice")
            .await
            .expect("the admin list");
        reload(&server).await;
        server
    }

    /// Puts alice's and bob's launcher tokens (back) in the token cache, which
    /// blocking or deleting an account empties.
    async fn cache_tokens(server: &TestServer) {
        for (token, id) in [(ALICE, "alice"), (BOB, "bob")] {
            server.state.token_cache.write().await.insert(
                token.to_string(),
                CachedUser {
                    user: server.user(id).0,
                    cached_at: Utc::now(),
                },
            );
        }
    }

    async fn reload(server: &TestServer) {
        let settings = crate::settings::load(&server.state.pool, &server.state.config).await;
        *server.state.settings.write().await = settings;
    }

    async fn serve(server: &TestServer) -> String {
        let app = crate::router(server.state.clone()).with_state(server.state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("a free port");
        let base = format!("http://{}", listener.local_addr().expect("the address"));
        tokio::spawn(async move {
            axum::serve(listener, app).await.expect("the test server");
        });
        base
    }

    /// No proxy (loopback), no redirects (the 303 is what is being tested).
    fn client() -> reqwest::Client {
        reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("an http client")
    }

    async fn ask_for_link(base: &str, token: &str) -> reqwest::Response {
        client()
            .post(format!("{base}/profile/server-admin/session"))
            .bearer_auth(token)
            .send()
            .await
            .expect("a response")
    }

    /// The `name=value` part of the session cookie a response set.
    fn session_cookie(response: &reqwest::Response) -> String {
        let cookie = response
            .headers()
            .get(reqwest::header::SET_COOKIE)
            .expect("a cookie")
            .to_str()
            .expect("ascii");
        assert!(cookie.starts_with("hydra_admin="), "{cookie}");
        assert!(cookie.contains("HttpOnly"), "{cookie}");
        assert!(cookie.contains("SameSite=Strict"), "{cookie}");
        assert!(cookie.contains("Path=/"), "{cookie}");
        cookie.split(';').next().unwrap().to_string()
    }

    /// Signs alice in the way the launcher does: link, then webview.
    async fn sign_in_from_launcher(base: &str) -> String {
        let link: Value = ask_for_link(base, ALICE).await.json().await.expect("json");
        let response = client()
            .get(format!("{base}{}", link["path"].as_str().unwrap()))
            .send()
            .await
            .expect("a response");
        assert_eq!(response.status(), Status::SEE_OTHER);
        session_cookie(&response)
    }

    async fn get_session(base: &str, cookie: &str) -> reqwest::Response {
        client()
            .get(format!("{base}/admin/api/session"))
            .header(reqwest::header::COOKIE, cookie)
            .send()
            .await
            .expect("a response")
    }

    #[test]
    fn admins_are_matched_by_id_from_the_environment_and_the_panel() {
        let mut settings = RuntimeSettings::from_config(&crate::config::Config::for_test());
        assert!(!settings.has_admins());
        assert!(!settings.is_admin("anyone"), "no list means nobody");

        settings.env_admin_users = vec!["EnvId1".to_string()];
        settings.admin_users = vec!["PanelId2".to_string()];

        assert!(settings.is_admin("EnvId1"));
        assert!(settings.is_admin("PanelId2"));
        assert!(!settings.is_admin("envid1"), "ids are compared exactly");
        assert!(!settings.is_admin(""));
        assert!(!settings.is_admin("someone-else"));
        assert!(settings.has_admins());
    }

    #[test]
    fn admin_ids_from_the_environment_keep_their_case() {
        assert_eq!(
            crate::settings::parse_admin_users(" AbC1 , ,xyz,AbC1"),
            vec!["AbC1".to_string(), "xyz".to_string()]
        );
    }

    #[tokio::test]
    async fn the_launcher_learns_whether_its_account_is_an_admin() {
        let server = server(None).await;
        let base = serve(&server).await;

        for (token, admin) in [(ALICE, true), (BOB, false)] {
            let body: Value = client()
                .get(format!("{base}/profile/server-admin"))
                .bearer_auth(token)
                .send()
                .await
                .expect("a response")
                .json()
                .await
                .expect("json");
            assert_eq!(body, json!({ "admin": admin }));
        }
    }

    #[tokio::test]
    async fn an_admin_gets_a_one_time_link_and_anyone_else_a_403() {
        let server = server(None).await;
        let base = serve(&server).await;

        let response = ask_for_link(&base, ALICE).await;
        assert_eq!(response.status(), Status::OK);
        let link: Value = response.json().await.expect("json");
        let path = link["path"].as_str().expect("a path");
        let code = path.strip_prefix("/admin/auth/").expect("an admin link");
        assert!(code.len() >= 32, "at least 128 bits: {code}");
        assert_eq!(link["expiresInSeconds"], 60);

        let response = ask_for_link(&base, BOB).await;
        assert_eq!(response.status(), Status::FORBIDDEN);
        let error: Value = response.json().await.expect("a json error");
        assert!(error["message"].as_str().unwrap().contains("not an admin"));

        let actor: String = server
            .scalar("SELECT actor FROM events WHERE kind = 'auth.admin.denied'")
            .await;
        assert_eq!(actor, "user:bob");
    }

    #[tokio::test]
    async fn an_allow_list_never_shuts_an_admin_out() {
        let server = server(None).await;
        server
            .settings(|settings| settings.allowed_users = vec!["bob".to_string()])
            .await;
        let base = serve(&server).await;

        assert_eq!(ask_for_link(&base, ALICE).await.status(), Status::OK);
    }

    #[tokio::test]
    async fn a_link_signs_in_once_and_then_explains_itself() {
        let server = server(None).await;
        let base = serve(&server).await;

        let link: Value = ask_for_link(&base, ALICE).await.json().await.unwrap();
        let url = format!("{base}{}", link["path"].as_str().unwrap());

        let first = client().get(&url).send().await.unwrap();
        assert_eq!(first.status(), Status::SEE_OTHER);
        assert_eq!(first.headers()[reqwest::header::LOCATION], "/admin");
        let cookie = session_cookie(&first);

        let second = client().get(&url).send().await.unwrap();
        assert_eq!(second.status(), Status::GONE);
        assert!(second.headers().get(reqwest::header::SET_COOKIE).is_none());
        let page = second.text().await.unwrap();
        assert!(page.contains("Reopen the admin panel from Hydra"), "{page}");

        let session: Value = get_session(&base, &cookie).await.json().await.unwrap();
        assert_eq!(session["method"], "launcher");
        assert_eq!(session["user"]["id"], "alice");

        let (actor, about, detail): (String, String, String) = sqlx::query_as(
            "SELECT actor, user_id, detail FROM events WHERE kind = 'auth.admin.login'",
        )
        .fetch_one(&server.state.pool)
        .await
        .expect("the sign-in event");
        assert_eq!((actor.as_str(), about.as_str()), ("user:alice", "alice"));
        assert!(detail.contains("launcher"));
    }

    #[tokio::test]
    async fn an_expired_link_is_refused() {
        let server = server(None).await;
        let base = serve(&server).await;

        let link: Value = ask_for_link(&base, ALICE).await.json().await.unwrap();
        server.state.admin_links.expire_all();

        let response = client()
            .get(format!("{base}{}", link["path"].as_str().unwrap()))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), Status::GONE);

        let made_up = client()
            .get(format!("{base}/admin/auth/{}", "0".repeat(64)))
            .send()
            .await
            .unwrap();
        assert_eq!(made_up.status(), Status::GONE);
    }

    #[tokio::test]
    async fn taking_an_account_off_the_list_ends_its_session_at_once() {
        let server = server(None).await;
        let base = serve(&server).await;
        let cookie = sign_in_from_launcher(&base).await;
        assert_eq!(get_session(&base, &cookie).await.status(), Status::OK);

        /* One more admin keeps the panel itself enabled. */
        server
            .settings(|settings| settings.admin_users = vec!["bob".to_string()])
            .await;
        assert_eq!(
            get_session(&base, &cookie).await.status(),
            Status::UNAUTHORIZED
        );

        /* Back on the list, the old cookie stays dead; a new link works. */
        server
            .settings(|settings| settings.admin_users = vec!["alice".to_string()])
            .await;
        assert_eq!(
            get_session(&base, &cookie).await.status(),
            Status::UNAUTHORIZED
        );
        let fresh = sign_in_from_launcher(&base).await;
        assert_eq!(get_session(&base, &fresh).await.status(), Status::OK);
    }

    /// A PUT of the admin list from the panel, as `cookie`.
    async fn save_admins(base: &str, cookie: &str, ids: &[&str]) -> reqwest::Response {
        client()
            .put(format!("{base}/admin/api/settings"))
            .header(reqwest::header::COOKIE, cookie)
            .json(&json!({ "adminUsers": ids }))
            .send()
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_removed_admin_put_back_later_does_not_get_old_cookies_back() {
        let server = server(None).await;
        let base = serve(&server).await;
        let alice = sign_in_from_launcher(&base).await;

        assert_eq!(
            save_admins(&base, &alice, &["alice", "bob"]).await.status(),
            Status::OK
        );

        /* bob signs in, is removed and put back without ever presenting his
        cookie in between: it is still dead. */
        let link: Value = ask_for_link(&base, BOB).await.json().await.unwrap();
        let response = client()
            .get(format!("{base}{}", link["path"].as_str().unwrap()))
            .send()
            .await
            .unwrap();
        let bob = session_cookie(&response);
        assert_eq!(get_session(&base, &bob).await.status(), Status::OK);

        assert_eq!(
            save_admins(&base, &alice, &["alice"]).await.status(),
            Status::OK
        );
        assert_eq!(
            save_admins(&base, &alice, &["alice", "bob"]).await.status(),
            Status::OK
        );
        assert_eq!(
            get_session(&base, &bob).await.status(),
            Status::UNAUTHORIZED
        );
        assert_eq!(get_session(&base, &alice).await.status(), Status::OK);
    }

    #[tokio::test]
    async fn blocking_then_unblocking_an_admin_does_not_revive_the_session() {
        let server = server(Some("hunter2")).await;
        let base = serve(&server).await;
        let alice = sign_in_from_launcher(&base).await;

        let login = client()
            .post(format!("{base}/admin/api/login"))
            .json(&json!({ "password": "hunter2" }))
            .send()
            .await
            .unwrap();
        let operator = session_cookie(&login);

        for blocked in [true, false] {
            let response = client()
                .post(format!("{base}/admin/api/users/alice/block"))
                .header(reqwest::header::COOKIE, &operator)
                .json(&json!({ "blocked": blocked }))
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), Status::OK);
        }

        assert_eq!(
            get_session(&base, &alice).await.status(),
            Status::UNAUTHORIZED
        );
        cache_tokens(&server).await;
        let fresh = sign_in_from_launcher(&base).await;
        assert_eq!(get_session(&base, &fresh).await.status(), Status::OK);
    }

    #[tokio::test]
    async fn a_deleted_admin_who_returns_is_not_an_admin() {
        let server = server(Some("hunter2")).await;
        server
            .settings(|settings| {
                settings.admin_users = vec!["alice".to_string(), "bob".to_string()]
            })
            .await;
        crate::settings::set(
            &server.state.pool,
            crate::settings::ADMIN_USERS,
            "alice,bob",
        )
        .await
        .unwrap();
        let base = serve(&server).await;
        let alice = sign_in_from_launcher(&base).await;

        let response = client()
            .delete(format!("{base}/admin/api/users/bob"))
            .header(reqwest::header::COOKIE, &alice)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), Status::OK);

        assert!(!server.state.settings.read().await.is_admin("bob"));
        let stored: String = server
            .scalar("SELECT value FROM server_settings WHERE key = 'admin_users'")
            .await;
        assert_eq!(stored, "alice");

        /* bob signs in to the server again: a plain user. */
        server.add_user("bob").await;
        cache_tokens(&server).await;
        assert_eq!(ask_for_link(&base, BOB).await.status(), Status::FORBIDDEN);

        let actor: String = server
            .scalar("SELECT actor FROM events WHERE kind = 'admin.admins.updated'")
            .await;
        assert_eq!(actor, "user:alice");
    }

    #[tokio::test]
    async fn the_last_admin_of_a_server_with_no_password_cannot_be_deleted() {
        let server = server(None).await;
        let base = serve(&server).await;
        let alice = sign_in_from_launcher(&base).await;

        let response = client()
            .delete(format!("{base}/admin/api/users/alice"))
            .header(reqwest::header::COOKIE, &alice)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), Status::BAD_REQUEST);
        let still: i64 = server
            .scalar("SELECT COUNT(*) FROM users WHERE id = 'alice'")
            .await;
        assert_eq!(still, 1, "nothing was deleted");
        assert_eq!(get_session(&base, &alice).await.status(), Status::OK);
    }

    #[tokio::test]
    async fn reset_on_a_launcher_only_server_keeps_the_admins() {
        let server = server(None).await;
        let base = serve(&server).await;
        let alice = sign_in_from_launcher(&base).await;

        let response = client()
            .put(format!("{base}/admin/api/settings"))
            .header(reqwest::header::COOKIE, &alice)
            .json(&json!({ "autoDeleteSaves": true, "backupsPerGameLimit": 3 }))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), Status::OK);

        let response = client()
            .delete(format!("{base}/admin/api/settings"))
            .header(reqwest::header::COOKIE, &alice)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), Status::OK);

        let keys: Vec<String> = sqlx::query_scalar("SELECT key FROM server_settings")
            .fetch_all(&server.state.pool)
            .await
            .unwrap();
        assert_eq!(keys, vec!["admin_users".to_string()]);
        let settings = server.state.settings.read().await.clone();
        assert_eq!(settings.admin_users, vec!["alice".to_string()]);
        assert_eq!(
            settings.backups_per_game_limit,
            server.state.config.backups_per_game_limit
        );
        assert_eq!(get_session(&base, &alice).await.status(), Status::OK);
    }

    #[tokio::test]
    async fn blocking_an_admin_ends_their_session_at_once() {
        let server = server(None).await;
        let base = serve(&server).await;
        let cookie = sign_in_from_launcher(&base).await;

        server
            .execute("UPDATE users SET is_blocked = 1 WHERE id = 'alice'")
            .await;
        assert_eq!(
            get_session(&base, &cookie).await.status(),
            Status::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn password_sessions_work_as_before() {
        let server = server(Some("hunter2")).await;
        let base = serve(&server).await;

        let options: Value = client()
            .get(format!("{base}/admin/api/login"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(options, json!({ "password": true, "launcher": true }));

        let response = client()
            .post(format!("{base}/admin/api/login"))
            .json(&json!({ "password": "hunter2" }))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), Status::OK);
        let cookie = session_cookie(&response);

        let session: Value = get_session(&base, &cookie).await.json().await.unwrap();
        assert_eq!(session["method"], "password");
        assert_eq!(session["user"], Value::Null);

        /* No admin accounts at all: the password alone still opens it. */
        server
            .settings(|settings| settings.admin_users.clear())
            .await;
        assert_eq!(get_session(&base, &cookie).await.status(), Status::OK);
    }

    #[tokio::test]
    async fn with_no_password_and_no_admins_the_panel_is_disabled() {
        let server = server(None).await;
        server
            .settings(|settings| settings.admin_users.clear())
            .await;
        let base = serve(&server).await;

        assert_eq!(get_session(&base, "").await.status(), Status::FORBIDDEN);
        let refused = client()
            .post(format!("{base}/admin/api/login"))
            .json(&json!({ "password": "" }))
            .send()
            .await
            .unwrap();
        assert_eq!(refused.status(), Status::FORBIDDEN);
    }

    #[tokio::test]
    async fn non_admins_asking_never_lock_the_password_out() {
        let server = server(Some("hunter2")).await;
        let base = serve(&server).await;

        for _ in 0..(server.state.config.login_max_attempts * 2) {
            assert_eq!(ask_for_link(&base, BOB).await.status(), Status::FORBIDDEN);
        }

        /* Every refusal is a 403, but the history has one, not a flood. */
        let denied: i64 = server
            .scalar("SELECT COUNT(*) FROM events WHERE kind = 'auth.admin.denied'")
            .await;
        assert_eq!(denied, 1);

        assert!(server.state.login_guard.read().await.is_empty());
        let response = client()
            .post(format!("{base}/admin/api/login"))
            .json(&json!({ "password": "hunter2" }))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), Status::OK);
    }

    #[tokio::test]
    async fn panel_actions_are_recorded_under_the_account() {
        let server = server(None).await;
        let base = serve(&server).await;
        let cookie = sign_in_from_launcher(&base).await;

        let response = client()
            .put(format!("{base}/admin/api/settings"))
            .header(reqwest::header::COOKIE, &cookie)
            .json(&json!({ "autoDeleteSaves": false }))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), Status::OK);

        let actor: String = server
            .scalar("SELECT actor FROM events WHERE kind = 'admin.settings.updated'")
            .await;
        assert_eq!(actor, "user:alice");

        /* The history names the account, and finds it by name. */
        let history: Value = client()
            .get(format!(
                "{base}/admin/api/events?kind=admin.settings&q=alice"
            ))
            .header(reqwest::header::COOKIE, &cookie)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let rows = history["rows"]
            .as_array()
            .unwrap_or_else(|| panic!("{history}"));
        assert_eq!(rows.len(), 1, "{history}");
        assert_eq!(rows[0]["actorUser"]["id"], "alice");
        assert_eq!(rows[0]["actorUser"]["displayName"], "alice");

        let response = client()
            .post(format!("{base}/admin/api/logout"))
            .header(reqwest::header::COOKIE, &cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), Status::OK);
        let actor: String = server
            .scalar("SELECT actor FROM events WHERE kind = 'auth.admin.logout'")
            .await;
        assert_eq!(actor, "user:alice");
    }

    #[tokio::test]
    async fn the_settings_screen_resolves_usernames_to_ids() {
        let server = server(None).await;
        server.add_user("u-7Hq2").await;
        server
            .execute("UPDATE users SET username = 'CarolPlays' WHERE id = 'u-7Hq2'")
            .await;
        let base = serve(&server).await;
        let cookie = sign_in_from_launcher(&base).await;

        let put = |body: Value| {
            let cookie = cookie.clone();
            let base = base.clone();
            async move {
                client()
                    .put(format!("{base}/admin/api/settings"))
                    .header(reqwest::header::COOKIE, cookie)
                    .json(&body)
                    .send()
                    .await
                    .unwrap()
            }
        };

        let response = put(json!({ "adminUsers": ["alice", "@carolplays"] })).await;
        assert_eq!(response.status(), Status::OK);
        let body: Value = response.json().await.unwrap();
        assert_eq!(body["current"]["adminUsers"], json!(["alice", "u-7Hq2"]));
        assert_eq!(body["admins"]["panel"][1]["username"], "CarolPlays");
        assert!(server.state.settings.read().await.is_admin("u-7Hq2"));

        let refused = put(json!({ "adminUsers": ["alice", "nobody-we-know"] })).await;
        assert_eq!(refused.status(), Status::BAD_REQUEST);
        let error: Value = refused.json().await.unwrap();
        assert!(error["message"]
            .as_str()
            .unwrap()
            .contains("nobody-we-know"));

        /* Removing every admin with no password would lock everyone out. */
        let refused = put(json!({ "adminUsers": [] })).await;
        assert_eq!(refused.status(), Status::BAD_REQUEST);

        let stored: String = server
            .scalar("SELECT value FROM server_settings WHERE key = 'admin_users'")
            .await;
        assert_eq!(stored, "alice,u-7Hq2", "a refused save changes nothing");
    }

    #[tokio::test]
    async fn environment_admins_cannot_be_removed_from_the_panel() {
        let mut server = server(None).await;
        let mut config = (*server.state.config).clone();
        config.admin_users = vec!["alice".to_string()];
        server.state.config = Arc::new(config);
        server.execute("DELETE FROM server_settings").await;
        reload(&server).await;
        let base = serve(&server).await;
        let cookie = sign_in_from_launcher(&base).await;

        let response = client()
            .put(format!("{base}/admin/api/settings"))
            .header(reqwest::header::COOKIE, &cookie)
            .json(&json!({ "adminUsers": [] }))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), Status::OK);
        let body: Value = response.json().await.unwrap();
        assert_eq!(body["admins"]["environment"][0]["id"], "alice");
        assert_eq!(get_session(&base, &cookie).await.status(), Status::OK);

        /* And Reset is safe for the same reason. */
        let response = client()
            .delete(format!("{base}/admin/api/settings"))
            .header(reqwest::header::COOKIE, &cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), Status::OK);
        assert_eq!(get_session(&base, &cookie).await.status(), Status::OK);
    }
}
