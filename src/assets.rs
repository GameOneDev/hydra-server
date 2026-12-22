//! The front end, embedded in the binary and served from one place.
//!
//! The admin panel and the user portal are separate apps that share a design
//! system and a component library, so everything lives under a single
//! `/assets/…` prefix and modules import each other by absolute URL. That
//! keeps the deployment story unchanged — one binary, no asset directory to
//! ship or misconfigure — while letting either app grow without copying the
//! other's building blocks.
//!
//! To add a file: drop it under `static/` and add one row to [`ASSETS`].

use crate::error::{ApiError, ApiResult};
use crate::state::AppState;
use axum::extract::Path;
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new().route("/assets/{*path}", get(asset))
}

macro_rules! assets {
    ($($path:literal),* $(,)?) => {
        &[$(($path, include_bytes!(concat!("../static/", $path)))),*]
    };
}

const ASSETS: &[(&str, &[u8])] = assets![
    // Design system and components, used by both apps and the homepage.
    "shared/app.css",
    "shared/licenses.txt",
    "shared/fonts/geist-latin.woff2",
    "shared/fonts/geist-latin-ext.woff2",
    "shared/fonts/geist-cyrillic.woff2",
    "shared/fonts/geist-mono-latin.woff2",
    "shared/js/api.js",
    "shared/js/dom.js",
    "shared/js/format.js",
    "shared/js/icons.js",
    "shared/js/router.js",
    "shared/js/stage.js",
    "shared/js/theme.js",
    "shared/js/components/ui.js",
    "shared/js/components/table.js",
    "shared/js/components/charts.js",
    "shared/js/components/events.js",
    // Admin panel.
    "admin/js/main.js",
    "admin/js/store.js",
    "admin/js/components/shell.js",
    "admin/js/components/palette.js",
    "admin/js/components/triggers.js",
    "admin/js/views/login.js",
    "admin/js/views/overview.js",
    "admin/js/views/events.js",
    "admin/js/views/users.js",
    "admin/js/views/user.js",
    "admin/js/views/saves.js",
    "admin/js/views/games.js",
    "admin/js/views/reports.js",
    "admin/js/views/storage.js",
    "admin/js/views/maintenance.js",
    "admin/js/views/schedule.js",
    "admin/js/views/webhooks.js",
    "admin/js/views/settings.js",
    // User portal.
    "portal/js/main.js",
    "portal/js/views/login.js",
    "portal/js/views/home.js",
    "portal/js/views/saves.js",
    "portal/js/views/library.js",
];

async fn asset(Path(path): Path<String>) -> ApiResult<Response> {
    let (_, body) = ASSETS
        .iter()
        .find(|(name, _)| *name == path)
        .ok_or_else(|| ApiError::not_found("asset not found"))?;

    /* Revalidate every load: the front end ships inside the binary, so a
    server upgrade must never be shadowed by a cached module. */
    const FRESH: &str = "no-cache";
    /* A font only changes when its file is replaced, and asking about it on
    every load would flash the fallback face first. */
    const A_WEEK: &str = "public, max-age=604800";

    let (content_type, caching) = match path.rsplit_once('.').map(|(_, ext)| ext) {
        Some("css") => ("text/css; charset=utf-8", FRESH),
        Some("js") => ("text/javascript; charset=utf-8", FRESH),
        Some("svg") => ("image/svg+xml", FRESH),
        Some("woff2") => ("font/woff2", A_WEEK),
        _ => ("text/plain; charset=utf-8", FRESH),
    };

    Ok((
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, caching),
        ],
        *body,
    )
        .into_response())
}
