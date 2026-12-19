# Changelog

## Unreleased

- Admin permissions belong to Hydra accounts: an account in `HYDRA_ADMIN_USERS` (or added on the panel's Settings screen, by username or id, saved as the id) opens `/admin` from the launcher with no separate login, through a one-time 60-second link (`POST /profile/server-admin/session`, `GET /admin/auth/{code}`; `GET /profile/server-admin` tells the launcher whether its account is an admin). `/capabilities` advertises `admin-panel`.
- Panel actions are recorded in the History under the acting account (`user:<id>`, shown by name and searchable by it) instead of `admin`; password sessions keep `admin`. Admin sign-outs are recorded too.
- Removing an account from the admin list, blocking or deleting it ends its open admin session on its next request, for good: re-adding or unblocking it later does not revive an old session cookie. Deleting an account also takes it off the panel's admin list (the last admin of a server with no password can't be deleted).
- *Reset to environment* keeps the admin accounts added on the panel, so it works on a server with no `HYDRA_ADMIN_PASSWORD`.
- A non-admin asking for an admin link is recorded (`auth.admin.denied`) at most once per account every 10 minutes; the 403 is still returned every time.
- *Run now* records the account that pressed it on everything the run writes: a failed run (`system.task.failed`) and the backup job's `system.backup`.
- `HYDRA_ADMIN_PASSWORD` is no longer required: the panel is enabled when it or an admin account is set. Admins always pass the allowed-users check.
- The panel shows who is signed in, marks admins on the Users screens, and tells a launcher session that ended to reopen the panel from Hydra instead of asking for a password.

## 4.4.1 - 2026-12-04

- Improve SQLite startup reliability with a single pooled connection and longer connection and busy timeouts.