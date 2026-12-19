mod achievements;
mod admin;
mod artifacts;
mod artwork;
mod assets;
mod auth;
mod backup;
mod client_ip;
mod cloud_saves;
mod combined_achievements;
mod config;
mod emulation;
mod error;
mod events;
mod games;
mod hd_screenshots;
mod hidden_games;
mod images;
mod jobs;
mod launcher;
mod limits;
mod members;
mod metrics;
mod playtime;
mod portal;
mod presence;
mod query;
mod ratelimit;
mod schedule;
mod settings;
mod shares;
mod sources;
mod souvenirs;
mod state;
mod storage;
#[cfg(test)]
mod testing;
mod triggers;
mod webhooks;

use axum::extract::{DefaultBodyLimit, State};
use axum::http::HeaderMap;
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use config::Config;
use serde_json::json;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use state::AppState;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::RwLock;
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;

#[tokio::main]
async fn main() {
    dotenvy::dotenv().ok();

    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "hydra_server=info,tower_http=info".into()),
        )
        .init();

    let config = Config::from_env();

    if let Err(err) = storage::ensure_layout(&config.storage_dir()) {
        panic!("failed to prepare the storage folder: {err}. Check that the data directory is writable by the user the server runs as");
    }

    /* Every upload and image link is built from this address. Said once at
    startup because nothing later can: a launcher that cannot connect to it
    never produces a request for the server to log. */
    if let Some(problem) = config::public_url_problem(&config.public_url, None) {
        tracing::warn!("HYDRA_SERVER_PUBLIC_URL: {problem}");
    }

    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .acquire_timeout(Duration::from_secs(30))
        .connect_with(
            SqliteConnectOptions::new()
                .filename(config.database_path())
                .create_if_missing(true)
                .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal)
                .synchronous(sqlx::sqlite::SqliteSynchronous::Normal)
                .busy_timeout(Duration::from_secs(30)),
        )
        .await
        .expect("failed to open database");

    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .expect("failed to run migrations");

    if config.admin_password.is_empty() && config.admin_users.is_empty() {
        tracing::warn!(
            "neither HYDRA_ADMIN_PASSWORD nor HYDRA_ADMIN_USERS is set — the admin panel is \
             disabled unless admin accounts were added from it earlier"
        );
    } else if config.admin_password.is_empty() {
        tracing::info!(
            "HYDRA_ADMIN_PASSWORD not set — the admin panel opens only from the launcher, \
             for the accounts in HYDRA_ADMIN_USERS"
        );
    }

    let bind = config.bind.clone();
    let public_url = config.public_url.clone();

    let runtime_settings = settings::load(&pool, &config).await;

    if runtime_settings.launcher.floor_overridden() {
        tracing::warn!(
            "launcher floor overridden: the minimum launcher is {}, below the {} this server \
             serves correctly. Older launchers are not told to update and may fail silently \
             (cloud saves, download sources and other features)",
            runtime_settings.launcher.minimum,
            launcher::FLOOR
        );
    }

    let app_state = AppState {
        pool,
        config: Arc::new(config),
        http: reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .expect("failed to build http client"),
        token_cache: Arc::new(RwLock::new(HashMap::new())),
        settings: Arc::new(RwLock::new(runtime_settings)),
        started_at: chrono::Utc::now(),
        metrics: Arc::new(metrics::Counters::default()),
        uploads: Arc::new(storage::InFlightUploads::default()),
        login_guard: Arc::new(RwLock::new(Default::default())),
        running_tasks: Arc::new(std::sync::Mutex::new(Default::default())),
        presence: Arc::new(RwLock::new(Default::default())),
        admin_links: Default::default(),
    };

    schedule::spawn(app_state.clone());

    events::record(
        &app_state,
        events::Event::system(
            "system.started",
            format!("Server started (v{})", env!("CARGO_PKG_VERSION")),
        ),
    )
    .await;

    let app = router(app_state.clone())
        .layer(axum::middleware::from_fn_with_state(
            app_state.clone(),
            count_request,
        ))
        .with_state(app_state);

    let listener = tokio::net::TcpListener::bind(&bind)
        .await
        .unwrap_or_else(|err| panic!("failed to bind {bind}: {err}"));

    tracing::info!("hydra-server listening on {bind} (public url: {public_url})");
    tracing::info!("point the launcher's self-hosted cloud setting at {public_url}");

    /* ConnectInfo gives the login lockout a real client address to key on. */
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    .expect("server error");
}

/// Counts every response for `/metrics`.
async fn count_request(
    axum::extract::State(state): axum::extract::State<AppState>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let response = next.run(request).await;
    state.metrics.observe_status(response.status().as_u16());
    response
}

fn router(_state: AppState) -> Router<AppState> {
    /* Save backups can be many GB — the storage routes stream to disk and
    must not be capped by the default body limit. */
    let storage_routes = Router::new()
        .route(
            "/storage/{token}",
            put(storage::upload).get(storage::download),
        )
        .layer(DefaultBodyLimit::disable());

    let api_routes = Router::new()
        .route(
            "/profile/games/artifacts",
            get(artifacts::list).post(artifacts::create),
        )
        /* Renaming a backup answers to both methods on purpose: the launcher
        sends PUT (upstream's own call, which the official API answers), and
        PATCH is what the route was first written for. Serving only one of
        them turns a rename into a 405. */
        .route(
            "/profile/games/artifacts/{id}",
            delete(artifacts::delete)
                .patch(artifacts::rename)
                .put(artifacts::rename),
        )
        .route(
            "/profile/games/artifacts/{id}/download",
            post(artifacts::download),
        )
        .route(
            "/profile/games/artifacts/shared-with-me",
            get(shares::shared_with_me),
        )
        .route("/profile/games/artifacts/{id}/share", post(shares::share))
        .route(
            "/profile/games/artifacts/{id}/share/{recipient_id}",
            delete(shares::unshare),
        )
        .route(
            "/profile/games/artifacts/{id}/shares",
            get(shares::list_shares),
        )
        .route(
            "/profile/games/artifacts/{id}/freeze",
            put(artifacts::freeze),
        )
        .route(
            "/profile/games/artifacts/{id}/unfreeze",
            put(artifacts::unfreeze),
        )
        /* Custom game artwork (Hydra Cloud's "Custom Image Sync"). The
        listing routes sit above the parameterised ones; static segments
        win in the router, so "artwork"/"artifacts" never get read as a
        shop name. */
        .route("/profile/games/artwork", get(artwork::list))
        .route(
            "/profile/games/artwork/{user_id}",
            get(artwork::list_for_user),
        )
        .route(
            "/profile/games/{shop}/{object_id}/artwork/{kind}/upload-url",
            post(artwork::upload_url),
        )
        .route(
            "/profile/games/{shop}/{object_id}/artwork/{kind}",
            put(artwork::save).delete(artwork::delete),
        )
        /* Cloud Save V2 (launcher 4.1.0+). Static segments before the
        parameterised /profile/games routes, same reason as artwork. */
        .route(
            "/profile/cloud-saves/snapshots",
            get(cloud_saves::list_snapshots).delete(cloud_saves::delete_snapshots),
        )
        .route(
            "/profile/cloud-saves/snapshots/{id}",
            delete(cloud_saves::delete_snapshot),
        )
        .route(
            "/profile/cloud-saves/snapshots/{id}/restore",
            post(cloud_saves::restore_snapshot),
        )
        .route(
            "/profile/cloud-saves/all-snapshots",
            get(cloud_saves::list_all_snapshots),
        )
        .route(
            "/profile/cloud-saves/prepare-snapshot",
            post(cloud_saves::prepare_snapshot),
        )
        .route(
            "/profile/cloud-saves/commit-snapshot",
            post(cloud_saves::commit_snapshot),
        )
        .route(
            "/profile/cloud-saves/snapshot-restore-manifest",
            get(cloud_saves::restore_manifest),
        )
        .route(
            "/profile/cloud-saves/snapshot-download-urls",
            get(cloud_saves::snapshot_download_urls),
        )
        /* 1080p copies of screenshots, attached to official Hydra's screenshot
        ids. The launcher routes this whole prefix here; the static `lookup`
        segment wins over the parameterised ones, same as artwork above. */
        .route(
            "/profile/hd-screenshots/lookup",
            post(hd_screenshots::lookup),
        )
        .route(
            "/profile/hd-screenshots/{screenshot_id}/upload-url",
            post(hd_screenshots::upload_url),
        )
        .route(
            "/profile/hd-screenshots/{screenshot_id}/failure",
            post(hd_screenshots::report_failure),
        )
        .route(
            "/profile/hd-screenshots/{screenshot_id}",
            put(hd_screenshots::save)
                .patch(hd_screenshots::set_visibility)
                .delete(hd_screenshots::delete),
        )
        .route("/profile/games/achievements", put(achievements::sync))
        .route(
            "/profile/games/achievements/{id}",
            delete(achievements::reset),
        )
        .route(
            "/profile/download-sources",
            get(sources::list)
                .post(sources::add)
                .delete(sources::remove),
        )
        .route("/profile/emulation-saves", get(emulation::list))
        .route(
            "/profile/emulation-saves/upload-url",
            post(emulation::create_upload_url),
        )
        .route(
            "/profile/emulation-saves/{id}",
            put(emulation::update).delete(emulation::delete),
        )
        .route(
            "/profile/emulation-saves/{id}/commit",
            post(emulation::commit),
        )
        .route(
            "/profile/emulation-saves/{id}/download-url",
            post(emulation::download_url),
        )
        .route(
            "/profile/playtime",
            get(playtime::heatmap).post(playtime::report),
        )
        .route("/profile/playtime/{user_id}", get(playtime::user_heatmap))
        .route("/profile/members/{user_id}", get(members::lookup))
        /* Achievement souvenirs. The per-souvenir routes sit under /profile,
        the profile-facing ones under /users/{id} — the same split upstream
        uses, and the launcher builds both. */
        .route(
            "/profile/souvenirs-visibility",
            patch(souvenirs::set_account_visibility),
        )
        .route(
            "/profile/souvenirs/{id}/visibility",
            patch(souvenirs::set_visibility),
        )
        .route("/profile/souvenirs/{id}", delete(souvenirs::delete))
        .route("/users/{user_id}/souvenirs", get(souvenirs::list_for_user))
        .route(
            "/users/{user_id}/souvenirs/{souvenir_id}/like",
            post(souvenirs::like),
        )
        .route(
            "/users/{user_id}/souvenirs/{souvenir_id}/report",
            post(souvenirs::report),
        )
        /* Souvenir thumbnails for the achievement list. Named as upstream
        names it, so the launcher reads the images off the same endpoint it
        already asks for a profile's achievements. */
        .route(
            "/users/{user_id}/games/achievements",
            get(souvenirs::user_game_achievements),
        )
        .route("/presigned-urls/{type}", post(images::presign))
        .route("/profile/stats/{user_id}", get(achievements::user_stats))
        .route(
            "/profile/achievements/combined",
            get(combined_achievements::combined),
        )
        .route(
            "/profile/game-links",
            put(combined_achievements::replace_links),
        )
        .route("/profile/achievements/{user_id}", get(achievements::recent))
        .route("/profile/banners/{user_id}", get(images::get_banner))
        .route("/profile/banner", delete(images::delete_banner))
        .route("/images/{*path}", get(images::serve))
        .route(
            "/profile/hidden-games",
            get(hidden_games::list)
                .post(hidden_games::hide)
                .delete(hidden_games::unhide),
        )
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024));

    Router::new()
        .route("/health", get(health))
        .route("/capabilities", get(capabilities))
        .route("/metrics", get(metrics::render))
        .merge(api_routes)
        .merge(storage_routes)
        .merge(assets::router())
        .merge(admin::router())
        .merge(portal::router())
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
}

/// Always `200`. `status` is "ok", except for a launcher older than a
/// configured minimum that predates the `launcher` object in `/capabilities`:
/// it shows `status` in its server pill, so that is where it is told to
/// update. Those launchers also treat it as a failed probe and switch their
/// self-hosted features off; see [`launcher::Policy::health_warning`].
async fn health(State(state): State<AppState>, headers: HeaderMap) -> Json<serde_json::Value> {
    let policy = state.settings.read().await.launcher;
    health_body(&policy, &headers)
}

fn health_body(policy: &launcher::Policy, headers: &HeaderMap) -> Json<serde_json::Value> {
    let status = policy
        .health_warning(headers)
        .unwrap_or_else(|| "ok".to_string());

    Json(json!({
        "status": status,
        "name": "hydra-server",
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

/// What this server can actually do, so the launcher never enables a feature
/// whose endpoints aren't here.
///
/// Upstream keeps adding subscription-gated features that the launcher routes
/// straight to whichever server is configured; without this the launcher can
/// only find out by getting a 404 mid-sync. `features` is the contract — the
/// launcher matches on those strings, and `version` (kept in step with the
/// launcher release this server targets) is only for display and support.
///
/// Unauthenticated on purpose: the launcher needs it before it has decided
/// whether the server is usable at all, and it discloses nothing user-specific.
///
/// `launcher` says which launchers this server asks to update (`minimum`, an
/// optional `recommended`) and the oldest this build serves correctly
/// (`floor`). It follows the admin panel live.
async fn capabilities(State(state): State<AppState>) -> Json<serde_json::Value> {
    let policy = state.settings.read().await.launcher;
    capabilities_body(&policy)
}

fn capabilities_body(policy: &launcher::Policy) -> Json<serde_json::Value> {
    Json(json!({
        "name": "hydra-server",
        "version": env!("CARGO_PKG_VERSION"),
        "launcher": policy.capabilities(),
        "features": [
            "cloud-saves-v2",
            "cloud-saves-v2-epic",
            "cloud-saves-v2-recompilation",
            "user-portal",
            "cloud-saves-legacy",
            "emulation-saves",
            "custom-artwork",
            "achievements",
            "playtime",
            "download-sources",
            "banners",
            "artifact-shares",
            "souvenirs",
            "hidden-games",
            "achievements-combined",
            "screenshots-hd",
            // `/profile/server-admin`: an admin account opens `/admin` from
            // the launcher with no password.
            ADMIN_PANEL,
            // The 5.x launcher's contract: the fixes it depends on, which
            // came in one release (5.0.1). The launcher holds cloud saves,
            // emulation saves, download sources and souvenirs back from a
            // server without it (a 4.4 server advertised the same base list).
            LAUNCHER_5,
        ],
    }))
}

/// The fixes launcher 5.x depends on: a game's snapshot id stays stable
/// across versions and a commit on a stale base answers 409 (cloud saves);
/// an unfinished emulation save lists `fileName` as "", never null;
/// download-source deletes read `all` and `downloadSourceId`; souvenirs
/// synced without a game key are repaired, the profile list is filled from
/// the catalogue, and an achievement reset takes `removeSouvenirs`.
const LAUNCHER_5: &str = "launcher-5";

/// The launcher may ask `/profile/server-admin` whether its account is an
/// admin here, and trade its token for a one-time `/admin/auth/{code}` link.
const ADMIN_PANEL: &str = "admin-panel";

#[cfg(test)]
mod capabilities_tests {
    use crate::launcher::{Policy, Version, FLOOR};
    use axum::http::{header::USER_AGENT, HeaderMap};

    fn policy() -> Policy {
        Policy {
            minimum: Version(5, 0, 3),
            minimum_set: true,
            recommended: Some(Version(5, 1, 0)),
            allow_below_floor: false,
        }
    }

    #[test]
    fn the_launcher_versions_are_advertised() {
        let body = super::capabilities_body(&policy()).0;
        assert_eq!(body["launcher"]["minimum"], "5.0.3");
        assert_eq!(body["launcher"]["recommended"], "5.1.0");
        assert_eq!(body["launcher"]["floor"], FLOOR.to_string());
    }

    #[test]
    fn health_tells_an_old_launcher_to_update() {
        let mut headers = HeaderMap::new();
        assert_eq!(super::health_body(&policy(), &headers).0["status"], "ok");

        headers.insert(USER_AGENT, "Hydra Launcher v4.4.1".parse().unwrap());
        let status = super::health_body(&policy(), &headers).0["status"].clone();
        assert!(status.as_str().unwrap().contains("5.0.3 or later"));
    }

    #[test]
    fn the_launcher_5_contract_is_advertised() {
        let body = super::capabilities_body(&policy()).0;
        let features: Vec<&str> = body["features"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f.as_str().unwrap())
            .collect();
        assert!(features.contains(&"launcher-5"));
    }

    #[test]
    fn the_admin_panel_handoff_is_advertised() {
        let body = super::capabilities_body(&policy()).0;
        assert!(body["features"]
            .as_array()
            .unwrap()
            .iter()
            .any(|feature| feature == "admin-panel"));
    }
}
