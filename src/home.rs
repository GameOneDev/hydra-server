//! `GET /`: the server's homepage, which sets a launcher up to use it.
//!
//! Its *Add to Hydra* button is a `hydralauncher://self-hosted?url=…` link carrying
//! `HYDRA_SERVER_PUBLIC_URL`. The launcher opens *Settings → Self-hosted
//! cloud storage* with that address filled in and tested, and the player
//! presses Save; a link never saves it alone (GameOneDev/hydra#64).
//!
//! The server's own address is what gets shared, and chat apps don't make a
//! `hydralauncher://` address clickable, so the button lives on the page that
//! address opens. It needs no sign-in: all it shows is the address every
//! launcher of this server is already given, and links to the admin panel
//! and the portal when they are on. The launcher never requests `/` itself:
//! its API routes are all elsewhere.

use crate::state::AppState;
use axum::extract::State;
use axum::http::{header::HOST, HeaderMap};
use axum::response::Html;
use axum::routing::get;
use axum::Router;

/// The launcher's link scheme and the host it handles this link under.
const DEEP_LINK_BASE: &str = "hydralauncher://self-hosted";

pub fn router() -> Router<AppState> {
    Router::new().route("/", get(page))
}

async fn page(State(state): State<AppState>, headers: HeaderMap) -> Html<String> {
    let public_url = state.config.public_url.trim_end_matches('/');
    let host = headers.get(HOST).and_then(|value| value.to_str().ok());
    let problem = crate::config::public_url_problem(public_url, host);
    let panels = Panels {
        admin: !state.config.admin_password.is_empty(),
        portal: state.config.portal_enabled,
    };
    Html(render(public_url, problem.as_deref(), panels))
}

/// The link that opens a launcher's self-hosted settings with `public_url`
/// filled in.
pub fn deep_link(public_url: &str) -> String {
    let mut link = reqwest::Url::parse(DEEP_LINK_BASE).expect("a valid base");
    link.query_pairs_mut().append_pair("url", public_url);
    link.to_string()
}

fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// The web apps this server has switched on, linked at the foot of the page.
#[derive(Clone, Copy, Default)]
struct Panels {
    admin: bool,
    portal: bool,
}

/// The page. `problem`: why launchers can't use `public_url` (it is still
/// shown, so whoever runs the server sees what to fix).
fn render(public_url: &str, problem: Option<&str>, panels: Panels) -> String {
    let url = escape(public_url);
    let link = escape(&deep_link(public_url));
    let problem = problem
        .map(|problem| {
            format!(
                r#"<div class="alert warning"><div class="stack"><span class="title">This address may not work for launchers</span><span class="detail">{}</span></div></div>"#,
                escape(problem)
            )
        })
        .unwrap_or_default();
    let links: Vec<&str> = [
        panels.portal.then_some(r#"<a href="/portal">My saves</a>"#),
        panels
            .admin
            .then_some(r#"<a href="/admin">Admin panel</a>"#),
    ]
    .into_iter()
    .flatten()
    .collect();
    let footer = if links.is_empty() {
        String::new()
    } else {
        format!(
            r#"<p class="muted small" style="margin: 0; text-align: center">{}</p>"#,
            links.join(" · ")
        )
    };
    format!(
        r##"<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="dark light" />
<meta name="robots" content="noindex" />
<title>Hydra cloud storage</title>
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='%237c6bff'/><path d='M9 22V10h3v4.6h8V10h3v12h-3v-4.6h-8V22z' fill='white'/></svg>" />
<link rel="stylesheet" href="/assets/shared/app.css" />
<script>
  try {{
    if (matchMedia("(prefers-color-scheme: light)").matches) document.documentElement.dataset.theme = "light";
  }} catch (_) {{}}
</script>
</head>
<body>
<div class="login-page">
  <main class="login-card" style="width: min(460px, 100%)">
    <div class="row">
      <div class="brand-mark">H</div>
      <div class="stack">
        <h1>Add this server to Hydra</h1>
        <span class="muted small">self-hosted cloud storage</span>
      </div>
    </div>
    <p class="text-2" style="margin: 0">Keep your cloud saves, achievements and playtime on this server instead of Hydra Cloud. Your Hydra account and friends stay the same.</p>
    {problem}
    <a class="btn primary" id="open" href="{link}" style="justify-content: center">Add to Hydra</a>
    <p class="muted small" style="margin: 0">Hydra opens <b>Settings → Self-hosted cloud storage</b> with this server filled in and tests it. Check the address, then press <b>Save</b>.</p>
    <hr style="border: none; border-top: 1px solid var(--border); margin: 4px 0; width: 100%" />
    <p class="muted small" style="margin: 0">Nothing happened? Hydra may be too old for this button (it needs a 5.x build), or not installed here. Paste this address in <b>Settings → Self-hosted cloud storage</b> (4.4.x: <b>Settings → Integrations → Self-hosted cloud storage</b>):</p>
    <div class="row" style="gap: 8px">
      <code class="mono truncate" id="url" style="flex: 1; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface-2)">{url}</code>
      <button class="btn" id="copy" type="button">Copy</button>
    </div>
    {footer}
  </main>
</div>
<script>
  document.getElementById("copy").addEventListener("click", async (event) => {{
    const button = event.currentTarget;
    try {{
      await navigator.clipboard.writeText(document.getElementById("url").textContent);
      button.textContent = "Copied";
    }} catch (_) {{
      getSelection().selectAllChildren(document.getElementById("url"));
      button.textContent = "Press Ctrl+C";
    }}
    setTimeout(() => (button.textContent = "Copy"), 2000);
  }});
</script>
</body>
</html>
"##
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_link_carries_the_public_url_encoded() {
        assert_eq!(
            deep_link("https://hydra.example.com:8788/cloud"),
            "hydralauncher://self-hosted?url=https%3A%2F%2Fhydra.example.com%3A8788%2Fcloud"
        );
        let link = reqwest::Url::parse(&deep_link("http://192.168.1.10:8788/a?b=1&c=2")).unwrap();
        assert_eq!(link.scheme(), "hydralauncher");
        assert_eq!(link.host_str(), Some("self-hosted"));
        let url = link
            .query_pairs()
            .find(|(key, _)| key == "url")
            .map(|(_, value)| value.into_owned());
        assert_eq!(url.as_deref(), Some("http://192.168.1.10:8788/a?b=1&c=2"));
    }

    #[test]
    fn the_page_links_and_shows_the_address_escaped() {
        let page = render("https://hydra.example.com/<x>", None, Panels::default());
        assert!(page.contains(
            r#"href="hydralauncher://self-hosted?url=https%3A%2F%2Fhydra.example.com%2F%3Cx%3E""#
        ));
        assert!(page.contains("https://hydra.example.com/&lt;x&gt;</code>"));
        assert!(!page.contains("<x>"));
        assert!(!page.contains("alert warning"));
        assert!(!page.contains("/admin") && !page.contains("/portal"));
    }

    #[test]
    fn the_page_links_the_panels_that_are_on() {
        let both = render(
            "https://h.example",
            None,
            Panels {
                admin: true,
                portal: true,
            },
        );
        assert!(
            both.contains(r#"<a href="/portal">My saves</a> · <a href="/admin">Admin panel</a>"#)
        );
        let admin = render(
            "https://h.example",
            None,
            Panels {
                admin: true,
                portal: false,
            },
        );
        assert!(admin.contains(r#"href="/admin""#) && !admin.contains(r#"href="/portal""#));
    }

    #[test]
    fn an_unusable_address_is_flagged() {
        let problem = crate::config::public_url_problem("http://0.0.0.0:8788", None);
        assert!(problem.is_some());
        let page = render("http://0.0.0.0:8788", problem.as_deref(), Panels::default());
        assert!(page.contains("alert warning"));
    }

    /// Over the assembled router: `/` is the page, and the launcher's own
    /// endpoints are untouched by it.
    #[tokio::test]
    async fn the_homepage_is_served_at_the_root() {
        let server = crate::testing::TestServer::start().await;
        let app = crate::router(server.state.clone()).with_state(server.state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("a free port");
        let base = format!(
            "http://{}",
            listener.local_addr().expect("the bound address")
        );
        tokio::spawn(async move {
            axum::serve(listener, app).await.expect("the test server");
        });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        let home = client.get(format!("{base}/")).send().await.unwrap();
        assert_eq!(home.status(), 200);
        assert!(home
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with("text/html")));
        let body = home.text().await.unwrap();
        assert!(body.contains("hydralauncher://self-hosted?url="));
        assert!(body.contains("Add to Hydra"));

        let health = client.get(format!("{base}/health")).send().await.unwrap();
        assert_eq!(health.status(), 200);
        let health: serde_json::Value = health.json().await.unwrap();
        assert_eq!(health["name"], "hydra-server");

        let gone = client.get(format!("{base}/connect")).send().await.unwrap();
        assert_eq!(gone.status(), 404);
    }

    #[tokio::test]
    async fn the_route_serves_the_configured_address() {
        let server = crate::testing::TestServer::start().await;
        let Html(body) = page(State(server.state.clone()), HeaderMap::new()).await;
        let expected = deep_link(server.state.config.public_url.trim_end_matches('/'));
        assert!(body.contains(&escape(&expected)));
    }
}
