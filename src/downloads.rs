//! What a save is called once a browser has downloaded it.
//!
//! The links the panel and the portal hand out are signed storage tokens, and
//! a browser names a file after its address. These carry a name of their own,
//! which `GET /storage/{token}` sends along. The launcher picks its own names,
//! so the links it gets carry none.

use crate::error::{ApiError, ApiResult};
use crate::state::AppState;
use crate::storage;
use serde::Deserialize;
use sqlx::Row;

/// Room for the browser's own " (1)" below the 255 bytes a file system allows.
const MAX_NAME_BYTES: usize = 150;
const MAX_EXTENSION_BYTES: usize = 16;

/// Which of several files with the same content someone asked for.
#[derive(Debug, Default, Deserialize)]
pub struct FileQuery {
    pub path: Option<String>,
}

/// One file of a cloud save, under the name it has in the game's folder. The
/// hash has to belong to the snapshot, so this can't be used to read arbitrary
/// blobs of an arbitrary user. A save slot and its backup copy share a hash,
/// and `path` tells them apart.
pub async fn snapshot_file_url(
    state: &AppState,
    snapshot_id: &str,
    hash: &str,
    path: Option<&str>,
) -> ApiResult<String> {
    let (owner, path): (String, String) = sqlx::query_as(
        "SELECT s.user_id, f.relative_path FROM cloud_save_snapshots s
         JOIN cloud_save_snapshot_files f ON f.snapshot_id = s.id
         WHERE s.id = ? AND f.hash = ?
         ORDER BY f.relative_path = ? DESC, f.relative_path LIMIT 1",
    )
    .bind(snapshot_id)
    .bind(hash)
    .bind(path)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("snapshot file not found"))?;

    /* Saves made on Windows may use its separator. */
    let base = path.rsplit(['/', '\\']).next().unwrap_or_default();

    Ok(storage::sign_named_download_url(
        state,
        &storage::cloud_save_blob_key(&owner, hash),
        file_name(base),
    ))
}

/// A save backup: "Hades (Before the boss).tar".
pub async fn backup_url(state: &AppState, id: &str) -> ApiResult<String> {
    let row = sqlx::query(
        "SELECT a.object_id, a.label, a.created_at, g.name AS game_name
         FROM artifacts a
         LEFT JOIN game_metadata g ON g.shop = a.shop AND g.object_id = a.object_id
         WHERE a.id = ?",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("backup not found"))?;

    let what = first_filled([text(&row, "game_name"), text(&row, "object_id")]);
    let which = label_or_day(&row, "created_at");

    Ok(storage::sign_named_download_url(
        state,
        &format!("artifacts/{id}.tar"),
        file_name(&format!(
            "{} ({which}).tar",
            what.unwrap_or("backup".into())
        )),
    ))
}

/// An emulation save: "Persona 3 (2026-03-14).ps2". The launcher sends the
/// file's own name along, and its extension is what an emulator goes by. A
/// memory card that belongs to no game keeps the rest of that name as well.
pub async fn emulation_save_url(state: &AppState, id: &str) -> ApiResult<String> {
    let row = sqlx::query(
        "SELECT e.object_id, e.label, e.file_name, e.updated_at, g.name AS game_name
         FROM emulation_saves e
         LEFT JOIN game_metadata g ON g.shop = e.shop AND g.object_id = e.object_id
         WHERE e.id = ?",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| ApiError::not_found("emulation save not found"))?;

    let own = text(&row, "file_name").unwrap_or_default();
    let (stem, extension) = split_extension(&own);
    let what = first_filled([
        text(&row, "game_name"),
        text(&row, "object_id"),
        Some(stem.to_string()),
    ]);
    let which = label_or_day(&row, "updated_at");

    Ok(storage::sign_named_download_url(
        state,
        &format!("emulation-saves/{id}.bin"),
        file_name(&format!(
            "{} ({which}).{}",
            what.unwrap_or("emulation save".into()),
            extension.unwrap_or("bin")
        )),
    ))
}

fn text(row: &sqlx::sqlite::SqliteRow, column: &str) -> Option<String> {
    row.get::<Option<String>, _>(column)
}

fn first_filled<const N: usize>(candidates: [Option<String>; N]) -> Option<String> {
    candidates
        .into_iter()
        .flatten()
        .map(|text| text.trim().to_string())
        .find(|text| !text.is_empty())
}

fn label_or_day(row: &sqlx::sqlite::SqliteRow, at: &str) -> String {
    let day = row.get::<String, _>(at).chars().take(10).collect();
    first_filled([text(row, "label")]).unwrap_or(day)
}

/// "Mcd001.ps2" as "Mcd001" and "ps2". What follows the last dot counts only
/// if it looks like an extension, which "v1.5 before the boss" does not.
fn split_extension(name: &str) -> (&str, Option<&str>) {
    match name.rsplit_once('.') {
        Some((stem, extension))
            if !stem.is_empty()
                && (1..=MAX_EXTENSION_BYTES).contains(&extension.len())
                && extension.bytes().all(|byte| byte.is_ascii_alphanumeric()) =>
        {
            (stem, Some(extension))
        }
        _ => (name, None),
    }
}

/// `raw` as a name every file system takes: one line, no path, nothing Windows
/// refuses, and short enough to keep its extension.
fn file_name(raw: &str) -> String {
    let spaced: String = raw
        .chars()
        .filter(|c| !is_invisible_mark(*c))
        .map(|c| match c {
            '/' | '\\' => '-',
            ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let clean = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean = clean.trim_end_matches(['.', ' ']);
    if clean.is_empty() {
        return "save".to_string();
    }
    if clean.len() <= MAX_NAME_BYTES {
        return clean.to_string();
    }

    let (stem, extension) = split_extension(clean);
    let tail = extension.map_or(String::new(), |extension| format!(".{extension}"));
    let mut end = MAX_NAME_BYTES - tail.len();
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{tail}", stem[..end].trim_end_matches(['.', ' ']))
}

/// Marks that show nothing and can turn the text around them, so that
/// "gpj.exe" reads as something else.
fn is_invisible_mark(c: char) -> bool {
    matches!(
        c,
        '\u{061C}'
            | '\u{200B}'..='\u{200F}'
            | '\u{2028}'..='\u{202E}'
            | '\u{2060}'..='\u{2069}'
            | '\u{FEFF}'
    )
}

/// The header that names a download. Whatever `name` holds, the result is
/// printable ASCII without a quote or a backslash inside the quotes: the first
/// form is for clients that only know plain names, the second carries the name
/// itself (RFC 6266).
pub fn content_disposition(name: &str) -> String {
    let plain: String = name
        .chars()
        .map(|c| match c {
            /* Some clients decode %41 in the plain form too. */
            '"' | '\\' | '/' | '%' => '_',
            ' '..='~' => c,
            _ => '_',
        })
        .collect();

    let mut encoded = String::with_capacity(name.len());
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || b"!#$&+-.^_`|~".contains(&byte) {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }

    format!("attachment; filename=\"{plain}\"; filename*=UTF-8''{encoded}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TestServer;
    use axum::extract::{Path, State};
    use axum::http::header;
    use base64::Engine;
    use serde_json::{json, Value};

    fn claims(url: &str) -> Value {
        let payload = url.split('.').rev().nth(1).expect("a token");
        let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(payload)
            .expect("a payload");
        serde_json::from_slice(&bytes).expect("claims")
    }

    /// Stores something under `key` and fetches it through `url`.
    async fn disposition(server: &TestServer, key: &str, url: &str) -> Option<String> {
        let path = storage::storage_path(&server.state, key);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"bytes").unwrap();

        let token = url.rsplit('/').next().unwrap().to_string();
        let response = storage::download(State(server.state.clone()), Path(token))
            .await
            .expect("the file");
        assert_eq!(response.headers()[header::CONTENT_LENGTH], "5");
        response
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .map(|value| value.to_str().expect("plain ASCII").to_string())
    }

    #[tokio::test]
    async fn a_download_is_named_after_what_it_is() {
        let server = TestServer::start().await;
        server
            .execute(
                "INSERT INTO game_metadata (shop, object_id, name, fetched_at)
                 VALUES ('steam', '1', 'Half-Life: Alyx', '2026'), ('steam', '3', 'Ōkami', '2026')",
            )
            .await;
        server
            .execute(
                "INSERT INTO artifacts
                    (id, user_id, shop, object_id, artifact_length_in_bytes, label, is_uploaded,
                     created_at, updated_at)
                 VALUES ('named', 'alice', 'steam', '1', 5, 'Before 3/4', 1, '2026-01-02T03:04:05Z', '2026'),
                        ('bare', 'alice', 'steam', '2', 5, ' ', 1, '2026-01-02T03:04:05Z', '2026')",
            )
            .await;
        server
            .execute(
                "INSERT INTO emulation_saves
                    (id, user_id, platform, emulator, save_identity, artifact_length_in_bytes,
                     file_name, shop, object_id, is_uploaded, created_at, updated_at)
                 VALUES ('card', 'alice', 'ps2', 'pcsx2', 'a', 5, 'Mcd001.ps2', NULL, NULL, 1, '2026', '2026-03-14T00:00:00Z'),
                        ('game', 'alice', 'ps2', 'pcsx2', 'b', 5, 'okami.ps2', 'steam', '3', 1, '2026', '2026-03-14T00:00:00Z'),
                        ('unsaid', 'alice', 'psp', 'ppsspp', 'c', 5, 'ULUS10041DATA00', NULL, NULL, 1, '2026', '2026-03-14T00:00:00Z')",
            )
            .await;
        server
            .execute(
                "INSERT INTO cloud_save_snapshots
                    (id, user_id, shop, object_id, version, status, aggregate_hash,
                     total_size_in_bytes, created_at, updated_at)
                 VALUES ('s', 'alice', 'steam', '1', 1, 'committed', 'h', 5, '2026', '2026')",
            )
            .await;
        server
            .execute(
                "INSERT INTO cloud_save_snapshot_files
                    (snapshot_id, variant_id, raw_path, relative_path, hash, size_in_bytes,
                     last_modified_at)
                 VALUES ('s', 'v', 'raw', 'slot0/save_00.sav', 'aa', 5, '2026'),
                        ('s', 'v', 'raw', 'slot0/save_00.sav.bak', 'aa', 5, '2026'),
                        ('s', 'v', 'raw', 'slot1\\save 01.sav', 'bb', 5, '2026')",
            )
            .await;
        let state = &server.state;

        for (url, key, expected) in [
            (
                backup_url(state, "named").await,
                "artifacts/named.tar".to_string(),
                "Half-Life Alyx (Before 3-4).tar",
            ),
            (
                backup_url(state, "bare").await,
                "artifacts/bare.tar".to_string(),
                "2 (2026-01-02).tar",
            ),
            (
                emulation_save_url(state, "card").await,
                "emulation-saves/card.bin".to_string(),
                "Mcd001 (2026-03-14).ps2",
            ),
            (
                emulation_save_url(state, "game").await,
                "emulation-saves/game.bin".to_string(),
                "Ōkami (2026-03-14).ps2",
            ),
            (
                emulation_save_url(state, "unsaid").await,
                "emulation-saves/unsaid.bin".to_string(),
                "ULUS10041DATA00 (2026-03-14).bin",
            ),
            (
                snapshot_file_url(state, "s", "aa", None).await,
                storage::cloud_save_blob_key("alice", "aa"),
                "save_00.sav",
            ),
            (
                snapshot_file_url(state, "s", "aa", Some("slot0/save_00.sav.bak")).await,
                storage::cloud_save_blob_key("alice", "aa"),
                "save_00.sav.bak",
            ),
            (
                snapshot_file_url(state, "s", "aa", Some("not in this save")).await,
                storage::cloud_save_blob_key("alice", "aa"),
                "save_00.sav",
            ),
            (
                snapshot_file_url(state, "s", "bb", None).await,
                storage::cloud_save_blob_key("alice", "bb"),
                "save 01.sav",
            ),
        ] {
            let url = url.expect(expected);
            assert_eq!(claims(&url)["key"], key);
            assert_eq!(claims(&url)["name"], expected);
            assert_eq!(
                disposition(&server, &key, &url).await,
                Some(content_disposition(expected))
            );
        }

        assert!(snapshot_file_url(state, "s", "cc", None).await.is_err());
        assert!(backup_url(state, "card").await.is_err());
        assert!(emulation_save_url(state, "named").await.is_err());
    }

    /// The launcher's links and the answers to them are what they were, and a
    /// link from before the update still works.
    #[tokio::test]
    async fn a_launcher_link_has_no_name() {
        let server = TestServer::start().await;
        let key = "artifacts/a.tar";

        let url = storage::sign_download_url(&server.state, key);
        let claims = claims(&url);
        assert_eq!(
            claims,
            json!({ "op": "get", "key": key, "max": 0, "exp": claims["exp"] })
        );
        assert_eq!(disposition(&server, key, &url).await, None);

        let old = jsonwebtoken::encode(
            &jsonwebtoken::Header::default(),
            &claims,
            &jsonwebtoken::EncodingKey::from_secret(server.state.config.secret.as_bytes()),
        )
        .expect("a token");
        assert_eq!(disposition(&server, key, &old).await, None);
    }

    #[test]
    fn a_header_names_the_file_twice() {
        assert_eq!(
            content_disposition("save_00.sav"),
            "attachment; filename=\"save_00.sav\"; filename*=UTF-8''save_00.sav"
        );
        assert_eq!(
            content_disposition("Ōkami (1).ps2"),
            "attachment; filename=\"_kami (1).ps2\"; filename*=UTF-8''%C5%8Ckami%20%281%29.ps2"
        );
    }

    /// Labels, paths and game names all come from someone else.
    #[test]
    fn no_name_can_break_out_of_the_header_or_the_folder() {
        for hostile in [
            "a\"; filename=\"b.exe",
            "a\r\nSet-Cookie: x=y\r\n\r\n<html>",
            "../../etc/passwd",
            "C:\\Windows\\system.ini",
            "nul\0 tab\t del\u{7f} next\u{85}",
            "a%22%0d%0a.sav",
            "save\u{202E}gpj.exe",
        ] {
            /* Raw as well: the header must not rely on the name being clean. */
            for name in [hostile.to_string(), file_name(hostile)] {
                let header = content_disposition(&name);
                assert!(
                    header.bytes().all(|byte| (b' '..=b'~').contains(&byte)),
                    "{header}"
                );
                assert_eq!(header.matches('"').count(), 2, "{header}");
                assert!(!header.contains(['\\', '/']), "{header}");
                axum::http::HeaderValue::from_str(&header).expect("a header");
            }
            let name = file_name(hostile);
            assert!(
                !name.contains(['/', '\\', '"', ':', '\u{202E}'])
                    && !name.contains(char::is_control),
                "{name}"
            );
        }

        for nothing in ["", " ", ".", "..", "...", "\r\n", "\u{202E}"] {
            assert_eq!(file_name(nothing), "save", "{nothing:?}");
        }
        assert_eq!(file_name(".sav"), ".sav");
    }

    #[test]
    fn a_long_name_is_cut_before_its_extension() {
        let name = file_name(&format!("{}.tar", "ō".repeat(400)));
        assert!(name.len() <= MAX_NAME_BYTES, "{}", name.len());
        assert!(name.ends_with("ō.tar"), "{name}");

        let name = file_name(&"x".repeat(400));
        assert_eq!(name.len(), MAX_NAME_BYTES);
        let name = file_name(&format!("a.{}", "y".repeat(400)));
        assert_eq!(name.len(), MAX_NAME_BYTES, "that is no extension");
    }
}
