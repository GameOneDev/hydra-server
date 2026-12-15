//! The launcher's version, read off the `User-Agent` it sends every request:
//! `Hydra Launcher v3.2.1`.

use axum::http::{header::USER_AGENT, HeaderMap};
use std::fmt;

const CLIENT: &str = "Hydra Launcher";
const MAX_LENGTH: usize = 32;

/// The oldest launcher this server build serves correctly.
///
/// 4.4.0: the fork's self-hosted launcher releases are the 4.4.x line (and
/// the coming 5.x), the end-to-end harness is run against 4.4.x launchers,
/// and 4.4.0 is the release whose recompilation cloud saves this server was
/// last brought in step with. Every endpoint and wire format a 4.4 launcher
/// uses is still served — the 5.x work only added to them — so 4.4.0 is the
/// line below which nothing has been checked against this build, not a line
/// above which something was removed.
///
/// It is also the default `minimum` in `/capabilities`, but only a minimum
/// the operator configured makes `/health` warn (see [`Policy::minimum_set`]):
/// fork launchers 4.1.x and 4.2.0 still talk to this server, and the warning
/// switches their self-hosted features off (see [`Policy::health_warning`]),
/// so a plain server upgrade must not send it.
pub const FLOOR: Version = Version(4, 4, 0);

/// Sent by launchers that understand the `launcher` object in
/// `/capabilities` and show their own update notice. A request carrying it
/// never gets the plain-text warning `/health` gives older clients.
pub const COMPAT_HEADER: &str = "x-hydra-compat";

/// A launcher version as `major.minor.patch`. A leading `v` is allowed, and a
/// pre-release or build suffix (`-beta.4`, `+abc`) is ignored for comparing,
/// so `5.0.3-beta.1` counts as `5.0.3`. Anything else does not parse, and an
/// unparseable version is "unknown": never warned about and never blocked.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Version(pub u64, pub u64, pub u64);

impl Version {
    pub fn parse(raw: &str) -> Option<Self> {
        let raw = raw.trim();
        let raw = raw.strip_prefix(['v', 'V']).unwrap_or(raw);
        let core = raw.split(['-', '+']).next()?;

        let mut parts = core.split('.');
        let mut next = || -> Option<u64> {
            let part = parts.next()?;
            if part.is_empty() || !part.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            part.parse().ok()
        };
        let version = Version(next()?, next()?, next()?);

        parts.next().is_none().then_some(version)
    }
}

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

/// Which launchers this server asks to update: the admin's choice, held to
/// the build's [`FLOOR`] unless the override is on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Policy {
    /// Launchers older than this are told to update.
    pub minimum: Version,
    /// `minimum` was configured (environment or admin panel) rather than
    /// left at the built-in [`FLOOR`]. Only a configured minimum makes
    /// `/health` warn; `/capabilities` reports `minimum` either way.
    pub minimum_set: bool,
    /// Launchers older than this are asked to update soon. Never below
    /// `minimum`.
    pub recommended: Option<Version>,
    /// Lets `minimum` sit below [`FLOOR`].
    pub allow_below_floor: bool,
}

impl Policy {
    /// Checks a policy the admin is about to save. The message is shown on
    /// the Settings screen as is.
    pub fn validate(&self) -> Result<(), String> {
        if self.minimum < FLOOR && !self.allow_below_floor {
            return Err(format!(
                "The minimum launcher can't be {}: launchers older than {FLOOR} are not served \
                 correctly by this server. Turn on \"Allow launchers below the server's floor\" \
                 to set it anyway.",
                self.minimum
            ));
        }

        if let Some(recommended) = self.recommended {
            if recommended < self.minimum {
                return Err(format!(
                    "The recommended launcher ({recommended}) can't be older than the minimum ({}).",
                    self.minimum
                ));
            }
        }

        Ok(())
    }

    /// Makes a policy from the environment or the database consistent rather
    /// than refusing it: a minimum below the floor without the override is
    /// raised to the floor, and a recommended version below the minimum is
    /// dropped. Returns what it changed, for a startup warning.
    pub fn settle(&mut self) -> Vec<String> {
        let mut changed = Vec::new();

        if self.minimum < FLOOR && !self.allow_below_floor {
            changed.push(format!(
                "minimum launcher {} is below this server's floor {FLOOR} and the floor override \
                 is off; using {FLOOR}",
                self.minimum
            ));
            self.minimum = FLOOR;
        }

        if let Some(recommended) = self.recommended {
            if recommended < self.minimum {
                changed.push(format!(
                    "recommended launcher {recommended} is older than the minimum {}; ignoring it",
                    self.minimum
                ));
                self.recommended = None;
            }
        }

        changed
    }

    /// The minimum sits below the floor: launchers the server doesn't serve
    /// correctly are let through without a warning.
    pub fn floor_overridden(&self) -> bool {
        self.minimum < FLOOR
    }

    /// The `launcher` object of `/capabilities`. `recommended` is left out,
    /// not sent as null, when there is none.
    pub fn capabilities(&self) -> serde_json::Value {
        let mut object = serde_json::json!({
            "minimum": self.minimum.to_string(),
            "floor": FLOOR.to_string(),
        });
        if let Some(recommended) = self.recommended {
            object["recommended"] = serde_json::Value::String(recommended.to_string());
        }
        object
    }

    /// What `/health` says to the client that sent `headers`: `None` for
    /// "ok", or the sentence an old launcher shows in its status tooltip.
    ///
    /// Only a launcher that names itself in the `User-Agent`, is older than
    /// a configured minimum ([`Policy::minimum_set`]), and doesn't send
    /// [`COMPAT_HEADER`] gets the sentence. A newer launcher reads the
    /// `launcher` object instead, and a monitor or curl always sees "ok".
    ///
    /// The sentence is not a soft note for those launchers. Every fork 4.x
    /// release (4.1.x, 4.2.0, 4.4.0-4.4.3) treats any `status` but "ok" as a
    /// failed probe: it shows the sentence in a degraded pill's tooltip, but
    /// also drops the server's capabilities, so every self-hosted feature
    /// gated on them (cloud saves, hidden games, achievements, HD screenshots,
    /// ...) switches off and souvenir uploads and profile souvenir lists go
    /// to official Hydra. 5.x launchers before the version check do the same
    /// from a cold start (they only keep features the same server already
    /// gave them in that run). Raising the minimum cuts those launchers off.
    pub fn health_warning(&self, headers: &HeaderMap) -> Option<String> {
        if !self.minimum_set || headers.contains_key(COMPAT_HEADER) {
            return None;
        }

        let reported = version(headers)?;
        let parsed = Version::parse(&reported)?;

        (parsed < self.minimum).then(|| {
            format!(
                "Update Hydra: this server needs launcher {} or later (you have {reported})",
                self.minimum
            )
        })
    }
}

pub fn version(headers: &HeaderMap) -> Option<String> {
    headers
        .get(USER_AGENT)
        .and_then(|value| value.to_str().ok())
        .and_then(from_user_agent)
}

/// `Hydra Launcher v3.2.1` -> `3.2.1`. Anything else — a browser, curl, a
/// launcher too old to say — is `None`, which callers read as no news.
fn from_user_agent(user_agent: &str) -> Option<String> {
    let rest = strip_prefix_ignoring_case(user_agent.trim_start(), CLIENT)?;
    let token = rest
        .trim_start()
        .trim_start_matches('/')
        .split_whitespace()
        .next()?;
    let version = token.strip_prefix(['v', 'V']).unwrap_or(token);

    plausible(version).then(|| version.to_string())
}

/// The header is written by anyone who can reach this server, so only
/// something shaped like a version reaches a column the panel prints.
fn plausible(version: &str) -> bool {
    version.len() <= MAX_LENGTH
        && version.starts_with(|c: char| c.is_ascii_digit())
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+' | '_'))
}

fn strip_prefix_ignoring_case<'a>(value: &'a str, prefix: &str) -> Option<&'a str> {
    let head = value.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| &value[prefix.len()..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_version_the_launcher_sends() {
        for agent in [
            "Hydra Launcher v3.2.1",
            "  hydra launcher V3.2.1  ",
            "Hydra Launcher/3.2.1",
            "Hydra Launcher v3.2.1 (win32; x64)",
        ] {
            assert_eq!(from_user_agent(agent).as_deref(), Some("3.2.1"), "{agent}");
        }

        assert_eq!(
            from_user_agent("Hydra Launcher v3.2.1-beta.4").as_deref(),
            Some("3.2.1-beta.4")
        );
    }

    #[test]
    fn anything_that_is_not_a_launcher_reports_nothing() {
        for agent in [
            "",
            "curl/8.4.0",
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
            "Hydra Launcher",
            "Hydra Launcher v",
        ] {
            assert_eq!(from_user_agent(agent), None, "{agent}");
        }
    }

    #[test]
    fn a_hostile_header_is_not_a_version() {
        let too_long = format!("Hydra Launcher v1.{}", "9".repeat(MAX_LENGTH));

        for agent in [
            "Hydra Launcher v<script>alert(1)</script>",
            "Hydra Launcher v3.2.1'; DROP TABLE users--",
            &too_long,
            /* A multi-byte lead must not panic on the prefix slice. */
            "Hydra Läuncher v3.2.1",
        ] {
            assert_eq!(from_user_agent(agent), None, "{agent}");
        }
    }

    #[test]
    fn versions_compare_as_major_minor_patch() {
        assert_eq!(Version::parse("4.4.1"), Some(Version(4, 4, 1)));
        assert_eq!(Version::parse("v5.0.3"), Some(Version(5, 0, 3)));
        assert_eq!(Version::parse("5.0.3-beta.1"), Some(Version(5, 0, 3)));
        assert_eq!(Version::parse("5.0.3+build.7"), Some(Version(5, 0, 3)));
        assert!(Version(4, 10, 0) > Version(4, 9, 9));

        for raw in [
            "", "5", "5.0", "5.0.3.1", "5..3", "a.b.c", "5.0.x", "-1.0.0",
        ] {
            assert_eq!(Version::parse(raw), None, "{raw}");
        }
    }

    fn policy(minimum: Version) -> Policy {
        Policy {
            minimum,
            minimum_set: true,
            recommended: None,
            allow_below_floor: false,
        }
    }

    #[test]
    fn the_built_in_minimum_never_warns() {
        let mut headers = HeaderMap::new();
        headers.insert(USER_AGENT, "Hydra Launcher v4.2.0".parse().unwrap());

        let mut default = policy(FLOOR);
        default.minimum_set = false;
        assert_eq!(default.health_warning(&headers), None);
        assert_eq!(default.capabilities()["minimum"], FLOOR.to_string());

        default.minimum_set = true;
        assert!(default.health_warning(&headers).is_some());
    }

    #[test]
    fn a_minimum_below_the_floor_needs_the_override() {
        let mut low = policy(Version(4, 3, 0));
        assert!(low.validate().unwrap_err().contains("4.4.0"));

        low.allow_below_floor = true;
        assert!(low.validate().is_ok());
        assert!(low.floor_overridden());

        let mut env = policy(Version(4, 3, 0));
        assert_eq!(env.settle().len(), 1);
        assert_eq!(env.minimum, FLOOR);
    }

    #[test]
    fn recommended_is_never_below_minimum() {
        let mut bad = policy(Version(5, 0, 3));
        bad.recommended = Some(Version(5, 0, 0));
        assert!(bad.validate().is_err());
        bad.settle();
        assert_eq!(bad.recommended, None);
        assert!(bad.capabilities().get("recommended").is_none());
    }

    #[test]
    fn only_an_old_launcher_without_the_compat_header_is_warned() {
        let rules = policy(Version(5, 0, 3));
        let with = |agent: &str, compat: bool| {
            let mut headers = HeaderMap::new();
            headers.insert(USER_AGENT, agent.parse().unwrap());
            if compat {
                headers.insert(COMPAT_HEADER, "1".parse().unwrap());
            }
            rules.health_warning(&headers)
        };

        assert_eq!(
            with("Hydra Launcher v4.4.1", false).as_deref(),
            Some("Update Hydra: this server needs launcher 5.0.3 or later (you have 4.4.1)")
        );
        assert_eq!(with("Hydra Launcher v4.4.1", true), None);
        assert_eq!(with("Hydra Launcher v5.0.3-beta.2", false), None);
        assert_eq!(with("Hydra Launcher v5.1.0", false), None);
        assert_eq!(with("Hydra Launcher v5.0", false), None);
        assert_eq!(with("curl/8.4.0", false), None);
        assert_eq!(rules.health_warning(&HeaderMap::new()), None);
    }

    #[test]
    fn reads_the_header_off_a_request() {
        let mut headers = HeaderMap::new();
        assert_eq!(version(&headers), None);

        headers.insert(USER_AGENT, "Hydra Launcher v4.0.0".parse().unwrap());
        assert_eq!(version(&headers).as_deref(), Some("4.0.0"));
    }
}
