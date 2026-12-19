# hydra-server

Self-hosted **Hydra Cloud storage** server for the [Hydra launcher](https://github.com/hydralauncher/hydra).

Hydra's subscription ("Hydra Cloud") pays for the storage behind cloud saves and
related sync features. This server lets you host that storage yourself — for you
and your friends — while **everything else keeps using the official Hydra
servers**: your account, login, friends, profiles, comments, the game catalogue
and download sources browsing all work exactly as before.

## What it provides

| Feature | Where it lives |
| --- | --- |
| Account, login, friends, profiles, catalogue | Official Hydra servers (unchanged) |
| Cloud save backups (Ludusavi tar bundles) | **this server** |
| Cloud Save V2 — per-file snapshot sync (launcher 4.1.0+) | **this server** |
| Emulation saves — PS1/PS2 memory cards, PSP savedata, GameCube/Wii | **this server** |
| Achievement sync across devices | **this server** |
| Achievement souvenirs — screenshots on the profile | **this server** |
| Screenshots (launcher 4.3.0+) — the screenshot itself, likes, comments | Official Hydra |
| Screenshots — a 1080p copy for accounts without a subscription (see [HD screenshots](#hd-screenshots)) | **this server** |
| Download source list sync across devices | **this server** |
| Profile banner image hosting | **this server** (URL saved to the official profile) |
| Custom game images (covers, icons, logos, banners) | **this server** |
| Admin panel (users, storage, history, quotas) | **this server** at `/admin` |
| User portal — players see and manage their own saves | **this server** at `/portal` |
| Event log, webhooks, Prometheus metrics, database backups | **this server** |

## How authentication works

The launcher sends its **official Hydra access token** with every request. This
server validates the token by calling the official API's `/profile/me` and uses
the returned identity — it never stores passwords and issues no accounts of its
own. If someone isn't logged into Hydra, they can't use your server.

Optionally restrict who may use the server with `HYDRA_ALLOWED_USERS`, or block
users from the admin panel.

The same Hydra accounts can run the server: an account listed in
`HYDRA_ADMIN_USERS` (or added on the panel's *Settings* screen) opens the admin
panel from inside the launcher, with no separate password — see
[Signing in from Hydra](#signing-in-from-hydra).

## Running

```bash
cargo build --release

HYDRA_ADMIN_PASSWORD=change-me \
HYDRA_SERVER_PUBLIC_URL=https://hydra-cloud.example.com \
./target/release/hydra-server
```

Or with Docker:

```bash
docker compose up -d
```

#### Using the pre-built image (GHCR)
By default, the compose file builds the image locally. To use the pre-built image from the GitHub Container Registry instead, edit `docker-compose.yml` and replace `build: .` with the image URL:
```yaml
services:
  hydra-server:
    image: ghcr.io/gameonedev/hydra-server:latest
```

#### Local Data Folder (Optional)
The `docker-compose.yml` file uses a Docker named volume for storage by default. If you prefer the data to be visible in a local `data` folder next to your compose file, change the `volumes` mapping in `docker-compose.yml` to `./data:/data`:
```yaml
    volumes:
      - ./data:/data
```
You can also remove the `volumes:` block at the bottom of the compose file if you do this.

Then, in a launcher patched with self-hosted cloud support:
**Settings → Integrations → Self-hosted cloud storage** → enter your server URL
and save. Cloud save / achievement sync features unlock immediately; no
subscription needed.

### Configuration (environment variables)

| Variable | Default | Description |
| --- | --- | --- |
| `HYDRA_SERVER_BIND` | `0.0.0.0:8788` | Listen address |
| `HYDRA_SERVER_PUBLIC_URL` | `http://<bind>` | URL clients reach the server on — **must** be set when behind a reverse proxy, or whenever the bind address is `0.0.0.0`, since upload/download URLs are built from it and the launcher connects to exactly what it is given. The server warns at startup when it can't work |
| `HYDRA_SERVER_DATA_DIR` | `./data` | SQLite database + stored save files |
| `HYDRA_OFFICIAL_API_URL` | `https://hydra-api-us-east-1.losbroxas.org` | Official API used to validate launcher tokens. If token validation fails with your launcher build, set this to the same API URL the launcher was built with (`MAIN_VITE_API_URL`) |
| `HYDRA_ADMIN_PASSWORD` | *(empty)* | Password for `/admin`. Empty switches password sign-in off; the panel is disabled only when there are no admin accounts either |
| `HYDRA_ADMIN_USERS` | *(empty)* | Comma-separated official Hydra user **ids** that may open `/admin` from the launcher, with no password. Always admins: the panel can add more but not remove these. See [Signing in from Hydra](#signing-in-from-hydra) |
| `HYDRA_SERVER_SECRET` | auto-generated | Secret signing storage URLs and admin sessions; persisted to `<data dir>/.secret` when auto-generated |
| `HYDRA_MAX_BYTES_PER_USER` | `0` (unlimited) | Per-user storage quota in bytes — counts save backups, Cloud Save V2 blobs (once per distinct file), emulation saves, custom game artwork, achievement souvenirs and HD screenshot copies. Profile banners and avatars are excluded: each is capped at 30 MB and replaces the file it supersedes, so they can't grow. Checked when an upload is authorized, against the size the launcher declares |
| `HYDRA_BACKUPS_PER_GAME_LIMIT` | `100` | Max save backups per game per user |
| `HYDRA_AUTO_DELETE_SAVES` | `true` | Delete a save the launcher replaces — the previous Cloud Save V2 version of a game, the previous save in an emulator slot. `false` keeps the older version instead: out of the launcher's way, still on the owner's quota, and deleted only by hand. Uploads that never finished are swept either way |
| `HYDRA_ALLOWED_USERS` | *(empty = everyone)* | Comma-separated official user ids or usernames allowed to use this server |
| `HYDRA_LOGIN_MAX_ATTEMPTS` | `8` | Failed sign-ins from one address before it is locked out |
| `HYDRA_LOGIN_LOCKOUT_MINUTES` | `15` | How long a locked-out address stays locked |
| `HYDRA_TRUST_PROXY_HEADERS` | `false` | Take the client address from forwarding headers. **Only enable behind a proxy you control** — otherwise a client can spoof its address and walk past the lockout |
| `HYDRA_TRUSTED_PROXY_HOPS` | `0` | Proxies that append to `X-Forwarded-For` after the entry you want: `0` for one reverse proxy, `1` with Cloudflare in front of it |
| `HYDRA_CLIENT_IP_HEADER` | *(empty = auto)* | Read the client address from this header only, when the default order isn't what your proxy sets |
| `HYDRA_PORTAL_ENABLED` | `true` | Serve the user portal at `/portal` |
| `HYDRA_OFFICIAL_LOGIN_PATH` | `/auth/login` | Path on the official API the portal posts its sign-in form to |
| `HYDRA_METRICS_ENABLED` | `true` | Serve Prometheus metrics at `/metrics` |
| `HYDRA_METRICS_TOKEN` | *(empty = open)* | Bearer token required to scrape `/metrics` |
| `HYDRA_BACKUP_INTERVAL_HOURS` | `24` | Hours between automatic database backups (`0` disables them). Seeds the backup task's cadence the first time the server starts; after that the *Schedule* screen owns it |
| `HYDRA_BACKUP_KEEP` | `7` | Automatic backups kept before the oldest is pruned |
| `HYDRA_EVENT_RETENTION_DAYS` | `90` | Days of history kept in the event log. How often the pruning runs is on the *Schedule* screen |
| `HYDRA_PRESENCE_IDLE_MINUTES` | `15` | Quiet minutes after which a launcher counts as away, so its next call is logged as coming online (`0` switches these events off) |
| `HYDRA_LAUNCHER_MINIMUM` | *(unset: `/capabilities` reports the floor, `4.4.0`, and `/health` warns no one)* | Launchers older than this are told to update: newer launchers read it from `/capabilities`, older ones see `/health` answer *"Update Hydra: this server needs launcher X or later (you have Y)"*. **For 4.x launchers (and 5.x before the version check) that notice is a failed server check: all their self-hosted features switch off and their souvenirs go to official Hydra until they update.** Can't be below the floor (it is raised to it, with a startup warning) unless `HYDRA_LAUNCHER_ALLOW_BELOW_FLOOR` is set. See [Launcher versions](#launcher-versions) |
| `HYDRA_LAUNCHER_RECOMMENDED` | *(unset)* | Launchers older than this are asked to update soon (a soft note). Ignored, with a startup warning, when below the minimum |
| `HYDRA_LAUNCHER_ALLOW_BELOW_FLOOR` | `false` | Allow `HYDRA_LAUNCHER_MINIMUM` below the floor. **Launchers older than the floor may fail silently** — cloud saves, download sources and other features. Only an explicit `true`/`1`/`yes`/`on` turns it on |

`HYDRA_MAX_BYTES_PER_USER`, `HYDRA_BACKUPS_PER_GAME_LIMIT`,
`HYDRA_AUTO_DELETE_SAVES`, `HYDRA_ALLOWED_USERS`, the admin accounts (added
to `HYDRA_ADMIN_USERS`, never replacing it) and the three
`HYDRA_LAUNCHER_*` settings can also be edited live from
the admin panel; values saved there are stored in the database and override the
environment until reset (a reset keeps the admin accounts added there).

The first three are the server's answer for everyone. Any one of them can be
overridden for a single account on that user's page in the panel — see
[Per-user limits](#per-user-limits).

### Admin panel

Open `https://your-server/admin` and sign in with `HYDRA_ADMIN_PASSWORD`, or
open it from Hydra with an admin account (below). The panel is a full
operations console for the server, in eleven screens.

#### Signing in from Hydra

A Hydra account can be an admin of the server, so whoever runs it doesn't need
a second login:

1. Have the person sign in to the server from Hydra once, so it knows them.
2. Make them an admin: add their username or id to **Settings → Admin
   accounts** (a username is saved as the account's id), or put their id in
   `HYDRA_ADMIN_USERS` and restart. The id is on the **Users** screen, under
   the name, and on the user's own page; it is the id the official Hydra API
   reports, not the username, because usernames can be given up and
   registered again by someone else.
3. In the launcher, **Settings → self-hosted server → Open admin panel**
   opens the panel already signed in as that account. The launcher shows the
   entry only to admins of a server that advertises `admin-panel` in
   `/capabilities`.

What happens underneath: the launcher asks `POST /profile/server-admin/session`
with its own Hydra token for a one-time link (`/admin/auth/<code>`, random,
valid for 60 seconds and for one use), and opens that in its window; the
server sets the usual admin cookie and goes to `/admin`. The token itself is
never put in a URL. `GET /profile/server-admin` answers `{"admin": true|false}`
for the launcher's account.

- **Who did what.** Everything done in the panel is recorded in the History
  under the account (`user:<id>`, shown by name), instead of `admin` as with
  the password. Sign-ins (`auth.admin.login`, with `method`), sign-outs
  (`auth.admin.logout`) and a non-admin asking for a link
  (`auth.admin.denied`, at most once per account every 10 minutes) are
  recorded too; changes to the admin list are
  `admin.admins.updated`.
- **Taking access away is immediate.** Every request checks the account is
  still an admin, still on the server and not blocked: removing someone from
  the list, blocking or deleting them ends their open session on their next
  click, and the panel tells them it ended. It stays ended: putting them back
  on the list or unblocking them later does not revive an old cookie, they
  open the panel from Hydra again. Deleting an account also takes it off the
  admin list, so it is not an admin if it signs in to the server again.
  Accounts from `HYDRA_ADMIN_USERS` can only be removed by changing the
  environment (a deleted one that returns is still an admin while it is
  listed there).
- **Admins are always allowed** on the server, even when *Allowed users*
  leaves them out.
- **No lockout trap.** Without `HYDRA_ADMIN_PASSWORD` the admin list can't be
  emptied from the panel, nor its last admin deleted, unless
  `HYDRA_ADMIN_USERS` has someone in it. *Reset to environment* clears every
  other override but keeps the admin list; a non-admin asking for a link never counts toward the password lockout.
- Over plain `http://` the cookie and link travel unencrypted, exactly like
  the password; put the server behind HTTPS if the network isn't yours.

**Overview** — headline totals (users, storage, cloud saves, backups), a
30-day activity chart, a live feed of what the server has been doing, the
biggest users and games, and a year of playtime. Anything that needs a human
gets an alert at the top with the screen that fixes it: uploads that never
finished, saves whose bytes are missing, users sitting at their quota.

**History** — the full event log, searchable and filterable by category
(sync / admin / auth / system), severity, kind, user and date range. It records
what the launchers did, every operator action, every sign-in and lockout, who
came online and when, and every background job — including things whose rows
are long gone, because a deleted save that leaves no trace is exactly the one
you end up asking about. Rows expand to the event's own detail.

**Columns** on that screen are yours to choose: the *Columns* button lists
every one the screen can draw — user, actor, game, IP address, category, size,
severity — and remembers what you picked in that browser. *When* and *Event*
stay, since something has to identify a row. **Other** is the catch-all: each
event kind keeps its own facts (how many files a sync moved, why an upload was
refused, how long someone had been away) and there is no column shape that fits
all of them, so that column renders whatever this row happened to record. The
full blob is still one click away in the expanded row.

**Users** — searchable, sortable directory with storage against quota. Each
account opens onto its own screen: what it stores broken down by kind, the
machines it syncs from (hostname, platform, last seen), its top games, and
tabs for saves, achievements, custom images, shares, download sources and
activity. Blocking, per-user limits (see below), a per-category data purge and
full deletion live there too, with byte counts reported for whatever was freed.

**Saves** — every stored save on the server in one filterable table, across
all three generations: Cloud Save V2 snapshots, legacy tarball backups and
emulation memory cards. Filter by kind, owner, game or state; sort by size to
find what is eating disk. V2 snapshots expand into their file manifest — each
file with its hash, size and a download of its own — and flag any file whose
bytes never arrived. Backups can be downloaded, frozen (exempt from the
per-game limit) or deleted.

**Games** — the same data pivoted by game: who plays it, what they store, how
long they have played, which custom art they picked. Names and covers resolve
from the Steam store for Steam games and from the official API's public
catalogue for Epic games, and are cached; a game whose lookup failed can be
retried from its own page.

**Reports** — souvenirs players reported, one row per picture however many
people flagged it: the owner, the game, the reasons, and every report with
who sent it and what they wrote, next to the picture itself. Each picture
gets one decision — **Dismiss** (nothing wrong), **Hide** (made private, off
the owner's profile for everyone else) or **Delete** (picture and file gone,
the owner's quota freed) — and **Reopen** undoes a decision made too fast.
Open reports drive the Overview alert and the count beside the screen;
handled ones move to *Resolved*. Every decision is recorded in *History*.
Hiding is the gentle option: the owner can make the picture public again
from the launcher, which is what *Delete* is for.

**Storage** — usage measured from disk rather than the database, per area,
next to what the database expects, so drift is visible. The integrity scan
reconciles both directions: rows whose bytes are gone (a restore would come
back short) and files no row points at (space nothing will reclaim). It only
reports — deleting is a separate, explicit step.

**Maintenance** — database backups (take one, download it, upload one taken
elsewhere, restore from any of them — see [Backups](#backups)), and a JSON
export of the whole inventory. The housekeeping itself lives on *Schedule*.

**Schedule** — the housekeeping, unattended: every task with what starts it,
how the last run went and when it is next due. Open one for its switch, *Run
now*, its triggers and its log; a run expands the way a *History* row does.
See [The schedule](#the-schedule).

**Webhooks** — send events anywhere that accepts a POST. Filter by event family
and minimum severity, pick the payload shape (full JSON, or a rendered message
for Discord/Slack), and set a secret to have each delivery signed. A test button
sends one immediately and reports the status code; a hook that fails twenty
times in a row switches itself off.

**Settings** — the default storage quota, the backups-per-game limit, whether
the server deletes a save the launcher replaces, the allowed-users list, and the
minimum and recommended launcher versions (see
[Launcher versions](#launcher-versions)), applied immediately and persisted. Each value shows all three layers: the
environment default, whether an override is saved, and what is in force.

#### Per-user limits

A user's page in the panel carries a **Limits** card: the storage quota, the
backups-per-game limit and automatic save deletion, each either following the
server's setting or set for that account alone. The directory marks accounts
that have their own with a *custom limits* pill, and *Follow the server* on the
card drops them again.

Turning **automatic save deletion** off — for one user or server-wide — stops
the server deleting a save it is replacing:

- Cloud Save V2 keeps the game's previous version alongside the current one.
  The launcher still sees exactly one save per game and restores the current
  one; older versions appear under *Saves* (and in the user's own portal) as
  *older version*, to download or delete.
- Emulation saves keep the slot's previous save the same way, out of the
  listing the launcher reads.

Kept versions hold on to their bytes, so they count against the owner's quota
until something deletes them. Turning deletion back on clears a game's kept
versions on its next sync; the *Delete retained older versions* task under
*Schedule* clears the rest, for games nobody syncs any more. Uploads that never finished
are swept regardless — they are abandoned bytes, not a save anyone chose.

Everywhere else: ⌘K (Ctrl-K) opens a command palette that jumps to any screen
or searches users and games, and the panel follows your system light/dark
theme with a toggle to override it.

### User portal

`https://your-server/portal` is the players' own view: what they have stored
here, how much of their quota it uses, which machines they sync from, and their
achievements, custom images, shares and playtime. They can download any save —
including individual files out of a cloud save — and delete what they no longer
want, without an operator in the loop. Where automatic save deletion is off,
the versions the server kept for them are listed as *older version*, so they
can reclaim their own quota.

Signing in asks for the Hydra account they already have. The server forwards
those credentials **once** to the official Hydra API (`HYDRA_OFFICIAL_LOGIN_PATH`,
the same exchange the launcher's own sign-in performs), uses what comes back to
confirm the identity against `/profile/me`, and then issues a session cookie of
its own — the password is never stored, logged or kept in memory afterwards.
Two fallbacks exist for deployments where that doesn't fit: pasting a launcher
access token, and **portal links** an operator mints from a user's page in the
admin panel, which sign that one account in for fifteen minutes.

Set `HYDRA_PORTAL_ENABLED=false` to switch the whole thing off.

### Monitoring

`GET /metrics` exposes Prometheus metrics: users, stored bytes by kind, save
counts, pending uploads, blob count, playtime, failing webhooks, events per
category in the last hour, database size, free disk, request and byte counters.
Nothing personal — counts and totals only. Set `HYDRA_METRICS_TOKEN` to require
a bearer token, or `HYDRA_METRICS_ENABLED=false` to remove the endpoint.

### Presence

The launcher never signs out — it just stops calling — so "online" here means
*calling at all*, and coming online is the first call after a gap of
`HYDRA_PRESENCE_IDLE_MINUTES`. That produces two event kinds:

- `user.first_seen` — the account's first ever request to this server.
- `user.online` — a client that had gone quiet is back, with how long it was
  away and the address it came from.

Nothing is written while a client keeps calling: the check is a read against an
in-memory table, and the durable `last_seen_at` column is what stops a restart
announcing everyone who was already here as newly arrived. Set the variable to
`0` if you would rather not have these events at all.

### The schedule

Seven jobs run unattended: the database backup, the sweep of abandoned
uploads, the orphaned-blob collection, the history prune, the game-metadata
refresh, the token-cache clear and the database compaction. *Schedule* lists
them; opening one shows what starts it, runs it now, and holds its log.

Each carries a list of triggers, and any one firing runs it:

| Trigger | Reads as |
| --- | --- |
| Timer | *every 2 days at 04:30 UTC*, *every 30 minutes*, *every month on the 1st* |
| Server start | *5 min after the server starts* — once per boot |
| After another task | *after Back up the database* |
| An event | *when cloud_save. happens*, with a floor on how often |
| A threshold | *when free disk space is below 5 GB* |

A threshold watches one of the numbers a job exists to fix — abandoned
uploads, games with no name, events past the retention window, database size,
free disk — and the editor shows what each reads right now.

Times are UTC. A run missed while the server was down happens once, not once
per period it slept through, and a job never runs twice at the same time.
Every run is recorded in the task's log and in *History*
(`system.task.ran`, `system.task.failed`, `admin.task.run`), so a webhook can
carry a failure somewhere you will see it.

Trigger edits are staged until *Save changes*. The metadata refresh, the
token-cache clear and the compaction start switched off; the rest start on,
and the backup keeps whatever `HYDRA_BACKUP_INTERVAL_HOURS` already asked for.

### Backups

The stored save files are content-addressed and easy to copy with any tool; the
database is the part that maps them back to games and users, so it is backed up
on its own schedule with SQLite's `VACUUM INTO` (a consistent copy of a live
database, no writer blocking). Backups land in `<data dir>/backups`, the oldest
beyond `HYDRA_BACKUP_KEEP` are pruned, and the panel can take one on demand or
hand you the file. When it runs unattended is set on
[the Schedule screen](#the-schedule).

**Restoring** happens from the panel too — *Maintenance → Database backups →
Restore*, which asks you to type `restore` first. The server does not swap the
file underneath itself (the pool has open connections and SQLite is mid-WAL);
it attaches the backup and replaces every table's rows inside one transaction,
so readers see the old database or the new one and nothing in between. No
restart, and the panel session survives it.

Three things worth knowing:

- **It is reversible.** A backup of the current database is taken first and
  named in the report, so restoring the wrong file costs one more click. That
  file is exempt from pruning for the run, so it can never delete the backup
  you are restoring from.
- **Save files on disk are untouched.** Rows from an older database can point
  at bytes that were already collected, and files uploaded since belong to no
  row — run *Storage → Integrity* afterwards, which reports both directions.
- **The schema has to match.** A backup taken before a migration is refused
  rather than restored into the wrong columns. Those still restore the old way:
  stop the server, put the file where `hydra-server.db` was, start it, and the
  migrations run against it.

*Upload backup* takes a file back the other way — a `.db` from this server that
lives somewhere else now — verifies it is a real, matching database, and puts
it in the backup directory ready to restore. Both the restore and the upload
are recorded in the event log, the restore at critical severity.

### Sign-in protection

Both password forms — the admin panel and the portal — lock an address out
after `HYDRA_LOGIN_MAX_ATTEMPTS` failures within fifteen minutes, and every
failure and lockout is recorded in the event log. Signing in from Hydra
needs no password and never counts toward the admin lockout.

### Client addresses behind a proxy

The address is the key for all of that, so getting it wrong is not cosmetic:
every sign-in is logged from the proxy, and one visitor's fumbled password
locks out everyone behind it. Set `HYDRA_TRUST_PROXY_HEADERS=true` when a proxy
is the only way in — until then the connecting socket is the only thing
believed, because a forwarding header is forgeable by anything that can reach
the server directly.

With that on, the address is taken from the first of these that carries one:

1. `CF-Connecting-IP`, then `True-Client-IP` — Cloudflare overwrites these on
   every request, so they hold even when a reverse proxy behind Cloudflare
   fills `X-Real-IP` in with Cloudflare's edge address.
2. `X-Forwarded-For`, counted **from the right** and skipping
   `HYDRA_TRUSTED_PROXY_HOPS` entries. Each proxy appends the address it saw,
   so the right-hand end was written by machines you run while the left-hand
   end is whatever the visitor claimed — Cloudflare appends to a header the
   visitor sent rather than replacing it, which is why "take the first entry"
   is forgeable. Leave the hop count at `0` for a single reverse proxy.
3. `X-Real-IP`.

If your proxy puts it somewhere else, name that header in
`HYDRA_CLIENT_IP_HEADER` and nothing else is consulted. Entries that aren't
addresses are discarded rather than passed through, since these strings become
rate-limit keys and log lines.

**To check it worked:** *Settings → Client addresses* shows what the server
made of the request that drew the screen — the address it settled on, the
header it came from, the socket it actually arrived on, and every forwarding
header that turned up. It also says so plainly when a proxy is clearly in front
and its headers are being ignored.

#### Extending the panel

The panel is deliberately modular, one module per screen:

| Layer | Where |
| --- | --- |
| API routes | `src/admin/<area>.rs`, merged in `src/admin/mod.rs` |
| Unattended work | a `Job` in `src/jobs.rs` (run by hand and by the schedule alike), triggered from `src/triggers.rs`, timed by `src/schedule.rs` |
| Screen | `static/admin/js/views/<area>.js`, routed in `static/admin/js/main.js` |
| Navigation | the `NAV` table in `static/admin/js/components/shell.js` |
| Shared UI | `static/shared/js/` — design system, tables, charts, dialogs, toasts |
| Portal | `src/portal/` and `static/portal/`, over the same shared UI |

A new screen is a new module, a new view file and one line in each of the three
registries; nothing else needs to change. Both front ends are embedded in the
binary and served from one place (`src/assets.rs`), so there is still a single
artifact to deploy — add a row there when you add a file under `static/`.

To record something new in the log, build an `events::Event` and hand it to
`events::record`; the History screen, the audit trail and every webhook pick it
up with no further wiring.

An event has a **title** (`summary`) and, optionally, a **description**. The
title is one line of the History list, so keep it short; anything that needs a
sentence (what happened, why, what to check) goes in `.description(...)`, which
is kept in the event's detail under `description` and shown in the detail view
you get by opening the row. A title past 140 characters is cut, and its full
text becomes the description, so a long one is never lost. In the list the title
is clipped to a line and its full text is the row's tooltip.

## API surface

Implements the endpoints the launcher routes to a self-hosted cloud server:

- `GET|POST /profile/games/artifacts`, `POST /profile/games/artifacts/{id}/download`,
  `DELETE|PUT|PATCH /profile/games/artifacts/{id}` (the launcher renames with
  PUT), `PUT …/{id}/freeze|unfreeze`
- `PUT /profile/games/achievements` (union merge by achievement name, earliest
  unlock wins), `DELETE /profile/games/achievements/{remoteGameId}`, which
  also deletes the game's souvenirs and their pictures with
  `?removeSouvenirs=true` (launcher 5's reset asks, ticked by default;
  without the parameter they stay, as for 4.x launchers; launcher 5 also
  sends the game's `shop` and `objectId`, so souvenirs stored before the
  game had a remote id are found even when its achievement row is gone). The
  launcher also sends `hasActiveSteamImport` per game, which is the only way
  this server can tell what its Steam integration brought in; a payload
  without it leaves the stored value alone
- `GET /profile/stats/{userId}` — the profile's achievement total, which the
  official API computes for subscribers only. Takes the same filter as the
  launcher's profile tabs (`?shop=steam&shop=launchbox`, and
  `?steamLibrary=true` for the Steam library tab), so the number follows the
  tab; null when this server has no achievements for that user, so nothing
  renders a misleading zero
- `GET /profile/achievements/combined?shop=&objectId=&language=` — launcher
  4.2.0's linked Steam/Epic achievement list, rebuilt here for when official
  Hydra won't answer it (see [Combined Steam/Epic achievements](#combined-steamepic-achievements))
- `PUT /profile/game-links` — which of the caller's Steam and Epic games are
  the same title, as the official catalogue links them; the launcher sends
  its whole set after every library sync
- `GET /profile/achievements/{userId}` — recently unlocked achievements for a
  profile, so members show recent activity the official API only compares for
  subscribers. Names and unlock times only; the launcher joins the public
  catalogue for icons and titles. Deliberately not under
  `/profile/games/achievements`, which the launcher mirrors to both servers
- `POST /profile/games/{shop}/{objectId}/artwork/{grids|heroes|logos|icons}/upload-url`,
  `PUT|DELETE /profile/games/{shop}/{objectId}/artwork/{kind}` — custom game
  images, uploaded here or picked from SteamGridDB
- `GET /profile/games/artwork`, `GET /profile/games/artwork/{userId}` — the
  launcher reads these back to repaint its library and to show other members'
  custom images on their profiles
- `GET /profile/games/artifacts/shared-with-me?objectId=&shop=`,
  `POST /profile/games/artifacts/{id}/share`, `DELETE …/{id}/share/{recipientId}`,
  `GET …/{id}/shares` — sharing a legacy backup with friends (launcher 4.x only)
- `GET|POST|DELETE /profile/hidden-games` — games the user concealed or hid on
  official Hydra, mirrored here so the artwork, stats, recent achievements and
  playtime this server answers for other members leave them out
- `GET|POST /profile/playtime`, `GET /profile/playtime/{userId}` — per-day
  playtime for the profile heatmap
- `GET /profile/members/{userId}` — whether a profile belongs to this server
  (`{ isMember }`), for the "same server" badge
- `GET /profile/banners/{userId}`, `DELETE /profile/banner` — the banner a
  member uploaded here, read back where official Hydra has none
- `GET|POST|DELETE /profile/download-sources` (`DELETE` takes the launcher's
  `all=` and `downloadSourceId=` as well as `removeAll=`, `id=` and `url=`)
- `GET /profile/emulation-saves`, `POST /profile/emulation-saves/upload-url`,
  `POST …/{id}/commit`, `POST …/{id}/download-url`, `PUT|DELETE …/{id}`
- `POST /presigned-urls/{background-image|profile-image}` — profile image
  uploads; images are served publicly from `GET /images/…`
- `POST /presigned-urls/achievement-image` — reserves an achievement souvenir
  and returns the presigned PUT for its screenshot
- `GET /users/{userId}/souvenirs`, `POST …/{souvenirId}/like`,
  `POST …/{souvenirId}/report` — the profile's souvenir tab
- `PATCH /profile/souvenirs/{id}/visibility`, `DELETE /profile/souvenirs/{id}`,
  `PATCH /profile/souvenirs-visibility` — hiding one souvenir, deleting one, and
  the account-level setting the launcher mirrors here
- `GET /users/{userId}/games/achievements?shop=&objectId=` — the souvenir
  thumbnail for each unlock, for the achievement list
- `POST /profile/hd-screenshots/{screenshotId}/upload-url`,
  `POST /profile/hd-screenshots/{screenshotId}/failure`,
  `PUT|PATCH|DELETE /profile/hd-screenshots/{screenshotId}`,
  `POST /profile/hd-screenshots/lookup` — 1080p copies of official Hydra's
  screenshots (see [HD screenshots](#hd-screenshots))
- `PUT|GET /storage/{token}` — S3-style presigned upload/download URLs
  (signed, short-lived, streamed to/from disk)
- `GET /health` — always `200`; `status` is `"ok"`, or an update notice for a
  launcher older than the minimum (see [Launcher versions](#launcher-versions))
- `GET /capabilities` — version, launcher versions and feature list (see below)
- `GET /metrics` — Prometheus metrics (see Monitoring)

### Cloud Save V2

Launcher 4.1.0 replaced the tarball-per-backup flow with per-file snapshots for
Steam games, 4.1.6 extended them to RetroArch and RPCS3 games, and 4.2.0 to
Epic Games. A save is a manifest of files, each content-addressed by SHA-256:

- `POST /profile/cloud-saves/prepare-snapshot` — registers the manifest and
  returns a presigned PUT for each blob the server doesn't already hold
  (everything else comes back as `skip`, so only changed files upload)
- `POST /profile/cloud-saves/commit-snapshot` — verifies the bytes landed and
  promotes the snapshot to the game's current save
- `GET|DELETE /profile/cloud-saves/snapshots?shop=&objectId=`
- `GET /profile/cloud-saves/all-snapshots` — every snapshot of the user,
  tagged with its game and marked `current` or `retained`
- `DELETE /profile/cloud-saves/snapshots/{id}` — deletes one retained
  version (the current save goes through the per-game delete above)
- `POST /profile/cloud-saves/snapshots/{id}/restore` — puts a retained
  version back in use; the two swap places, so it can be undone
- `GET /profile/cloud-saves/snapshot-restore-manifest?snapshotId=`
- `GET /profile/cloud-saves/snapshot-download-urls?snapshotId=`

Notable behaviour:

- **Conflict detection.** Every commit bumps the snapshot `version`. The
  launcher sends the version it started from as `baseVersion`; if another
  machine has committed since, the upload is refused with `409` instead of
  overwriting the newer save.
- **Deduplication.** Blobs are stored once per user per hash, so a file shared
  across variants or games costs one copy — and re-syncing an unchanged save
  transfers nothing.
- **Integrity.** Blob uploads are hashed as they stream and rejected if they
  don't match the hash the URL was signed for, so a content-addressed object
  can never hold the wrong bytes.
- **Garbage collection.** Blobs are deleted once no manifest references them;
  abandoned uploads are swept after 24 hours.
- **Epic Games (4.2.0).** Epic games sync as `shop=epic` with a
  `namespace:catalogItemId` object id, one opaque folder per Epic account.
  The server advertises `cloud-saves-v2-epic`, and the launcher keeps Epic V2
  off on servers that don't — they refuse the shop. Epic's own cloud saves
  (through Legendary) and Epic achievements never come here; they go to Epic
  and the official API.
- **Recompilations (4.4.0).** A recompilation is a PC port of a LaunchBox game
  (Ship of Harkinian for Ocarina of Time, say), and its saves are not the
  emulator's. The launcher sends `shop=launchbox` with the LaunchBox id as
  `objectId` and the port as a separate `recompilationSlug`, on prepare, on the
  snapshot listing and on delete, and expects the manifest's `snapshot` to hand
  the slug back beside the id. A server that ignored the slug would file the
  port's saves under the plain game and, worse, delete the emulator's saves
  when the port's are deleted, so this one keeps them apart. Stored, the pair
  is the launcher's own key for a port, `<objectId>:<slug>`; no plain LaunchBox
  id contains a colon, so existing saves are untouched. A slug on anything but
  a LaunchBox game, or a malformed one, is refused with `400` rather than
  ignored. The server advertises `cloud-saves-v2-recompilation`, and the
  launcher leaves recompilation saves off on servers that don't.
- **Re-preparing a commit.** A commit whose pending snapshot was swept, or
  whose blobs never all arrived, answers with
  `game/cloud-save-pending-snapshot-not-found` or `…-incomplete` in `code`,
  which is what makes the launcher prepare the upload again.
- **Emulator save states.** Launcher 4.1.6 also syncs RetroArch and RPCS3
  saves through V2, and tags each save state with what produced it
  (`stateMetadata`: emulator, core, version, host platform) so a restore puts
  it back where it loads. The tag is stored with the file and returned on the
  manifest and download URLs; a malformed one is refused at prepare. A server
  older than 4.1.6 drops it.

The legacy artifact endpoints stay in place — the launcher still uses them for
non-Steam games and for older clients.

### Achievement souvenirs

The launcher takes a screenshot when an achievement pops and files it on the
player's profile. Several achievements that unlock together share one picture,
so the picture is the record and the achievement names hang off it.

The upload is a handshake, because the row exists before the bytes do:

1. `POST /presigned-urls/achievement-image` reserves the capture's `clientId`
   and answers with the storage key and a presigned PUT.
2. The launcher PUTs the screenshot to `/storage/{token}`.
3. `PUT /profile/games/achievements` arrives with the souvenir next to the
   achievements it belongs to, which files it and makes it visible.

The launcher retries the whole sequence with the same `clientId` until the
server acknowledges it, so every step is idempotent: re-authorizing returns the
same key (`status: "claimed"` once the bytes are here), and re-syncing returns
the same souvenir id. Failures answer with the codes the launcher's retry policy
knows — `achievements/souvenir-conflict` plus a `reason`, or
`achievements/souvenir-upload-incomplete` — so a souvenir that only needs
another attempt gets one instead of being dropped. A full account is refused
with `achievements/souvenir-limit-reached`, which the launcher reads as "sync
the achievements without the picture": since 4.2.0 it gives up on a souvenir
after 20 refusals it doesn't recognise, and a quota refusal is no reason to
spend them.

Notable behaviour:

- **One souvenir per achievement, per game.** A second capture for an
  achievement that already has one is refused with `achievement_already_assigned`
  and the launcher syncs the achievements without it. Names are compared
  upper-cased and scoped to the game, since plenty of games ship an `ACH_WIN`.
  A list longer than the launcher's own cap of 50 is truncated rather than
  refused — refusing it makes the launcher rotate its id and re-upload the
  screenshot, on a loop.
- **Nothing is visible until it is complete.** A reservation whose upload never
  arrived shows on no profile, counts against the quota while its bytes sit on
  disk, and is swept by *Maintenance → Sweep abandoned uploads*.
- **Profiles with nothing here.** An empty `GET /users/{id}/souvenirs` sends
  the launcher to official Hydra for that profile, so a Hydra Cloud
  subscriber's souvenirs still show to your members — whether they have never
  signed in here or joined with a tab already full over there. Which of the two
  it was is reported as `isMember`. A profile this server doesn't know reports
  `hiddenReason: null` rather than "private": claiming a stranger's souvenirs
  are hidden would render a locked tab and stop the fallback.
- **Two levels of privacy.** Each souvenir is `PUBLIC` or `PRIVATE`, and the
  whole tab is gated by the account-level setting from the official profile.
  That setting lives on the official API, so the launcher mirrors it here; until
  it does, the default is `PRIVATE` and other members see `hiddenReason`. On
  this server "friends only" means "members of this server" — the official
  friend graph isn't visible from here, and everyone who can reach this server
  is someone you let in.
- **No notifications.** Upstream notifies you when someone likes your
  souvenir; those arrive on the official API's event stream, which knows
  nothing about souvenirs stored here. The like count on the picture is where
  it shows up instead.
- **Likes and reports.** Any member can like another's souvenir (one POST
  toggles) or report it. A report is recorded and raised as a warning in the
  event log with who, why and which picture, and waits on the *Reports*
  screen until an operator dismisses it, hides the picture or deletes it.
  The record outlives the souvenir being deleted. Reports are capped at 30
  per person per hour.
- **Two things this server can't know.** Achievement display names, icons and
  points come from the public catalogue, so souvenirs are served with raw
  achievement names and the launcher joins the catalogue for the rest — the same
  split the recent-achievements endpoint already uses. And because rarity is
  computed from those catalogue points, `sortBy=rare` falls back to ordering by
  capture time.

Souvenir images are served from `GET /images/souvenirs/…` under an unguessable
name, like banners and custom artwork: hiding a souvenir removes it from the
profile and from the achievement list, but does not make its URL stop working
for someone who already has it.

### Combined Steam/Epic achievements

Launcher 4.2.0 shows one achievement list for a game owned on both Steam and
Epic, built by official Hydra from its catalogue. The launcher asks official
Hydra first and comes here only when that gave it nothing — the official view
may be for subscribers only — so where it is available, it wins.

This server rebuilds it from three things:

- **Which games go together.** The official profile tells the launcher which
  Steam app and Epic item are one title (`canonicalId`), and the launcher
  passes that on through `PUT /profile/game-links`. A game linked to nothing,
  or to no second store, answers `200` with an empty list (`canonicalId: null`,
  `achievements: []`), and the launcher shows its own list as before. It is
  deliberately not a `404`: launcher 4.3.0 treats any 4xx except `401` as the
  server failing and stops asking about that game for 1, then 5, then 30
  minutes — which is nearly every game, since most are on one store only.
- **Which achievements are the same one.** Matched by display name, ignoring
  case and punctuation, in order: the second "Chapter Complete" on Steam pairs
  with the second one on Epic. Official Hydra has its own mapping; this is the
  approximation. An achievement whose stores name it differently shows as two
  rows rather than pairing with the wrong one.
- **Names, icons and points** from the official catalogue, fetched with the
  caller's own access token and cached for six hours. Unlock times and
  souvenir pictures are this server's own — Steam unlocks from the regular
  sync, Epic ones from the launcher's Epic mirror.

Advertised as `achievements-combined`.

### Launcher 4.3.0

4.3.0 needs nothing from this server to keep working: the endpoint set the
launcher sends here is the same as 4.2.0's, the achievement sync payload is
unchanged, and so is the Cloud Save V2 wire format. Most of what it adds runs
on official Hydra, on paths this server doesn't serve, so the launcher never
routes it here:

- **Screenshots** — capture, upload (`/presigned-urls/screenshot`,
  `/profile/screenshots/…`), the profile tab, likes, comments and moderation.
  All of it stays on official Hydra, which keeps the 720p screenshot. This
  server only adds a sharper copy for accounts without a subscription — see
  [HD screenshots](#hd-screenshots). Not to be confused with achievement
  souvenirs, which are stored here.
- **Global leaderboards** (`/leaderboards/…`) and their notifications.
- **Achievement sets** and the redesigned achievement list, which read the
  official catalogue.

The one behaviour that changed on this side is the combined Steam/Epic view
above: it answers `200` with an empty list where it used to answer `404`.

### Launcher 4.4.0

4.4.0 changes one thing this server has to answer: Cloud Save V2 for
recompilations, described under [Cloud Save V2](#cloud-save-v2) above. The rest
of what it adds runs on official Hydra, on paths this server doesn't serve:

- **Recompilations** themselves — the catalogue (`/games/launchbox/…/recompilations/…`),
  installing a port, and the ROM sources. Only their cloud saves come here.
- **Missions, trails and progress** (`/profile/missions`, `/profile/trails`,
  `/profile/progress`) and their claims.
- **Chat** conversations and official Hydra messages (`/profile/chats`,
  `/profile/official-messages`).
- **Screenshots** — capture and sharing changes, failure notifications and the
  option to hide community screenshots. The upload path and the screenshot shape
  are unchanged, so [HD screenshots](#hd-screenshots) work as before.

The achievement sync, souvenir, artwork, download-source, hidden-game, playtime
and banner calls are all unchanged.

### Launcher 5.0 (the Rust rewrite)

Upstream rewrote the launcher in Rust for 5.0. The fork's self-hosted layer
has been ported onto it, with the same features as 4.4.x except: no
save sharing, no new or renamed legacy (v1) backups and no legacy
automatic sync (5.x lists, unpins, deletes and restores the v1 backups
kept here). Until a fork 5.x release is out, stay on fork launcher 4.4.x. **Deploy this server version before anyone moves to a fork 5.x
build.** Everything below also applies to 4.x launchers, which keep working.

What changed on this side for 5.x:

- **Cloud Save V2 keeps one snapshot id per game.** The launcher (4.x and
  5.x alike) uploads each version after the first expecting the game's
  current snapshot id back, and throws away a commit whose id moved. Older
  servers minted a new id at every upload, so every second and later upload
  of a game failed in the launcher after the server had already stored it.
  A commit now hands the game's id to the new version and keeps the replaced
  one (when kept) under an id of its own; restoring a kept version swaps the
  same way.
- **A commit re-checks the version it was prepared from** and answers `409`
  with `code: game/cloud-save-snapshot-conflict` when another machine
  committed in between, instead of silently replacing that machine's save.
- **Emulation saves** send `fileName` as `""` rather than `null`; 5.x drops a
  save with a null name.
- **Download sources**: `DELETE` understands the launcher's `all=` and
  `downloadSourceId=` (before, every delete removed nothing).
- **Souvenirs**: 5.x syncs achievements without `shop`/`objectId`, so a
  souvenir can be stored before its game's key is known; the next sync that
  carries the key repairs it. The profile list fills each achievement's
  display name, description, icon and points from the official catalogue,
  which 5.x no longer joins itself.
- **Achievement reset** takes `?removeSouvenirs=true|false`: fork 5.x
  asks whether the game's souvenirs go too (ticked by default) and sends
  the game's `shop`/`objectId`, so souvenirs stored without a remote id are
  found. Without the parameter souvenirs stay, as for 4.x launchers.

The rest of the endpoint set and every wire format are unchanged. Of what
5.x adds, cloud gifts, save statistics, RetroAchievements sync, the
play-activity leaderboard heatmap and the new screenshot tiers all run on
official Hydra and never come here.

### HD screenshots

Launcher 4.3.0 uploads screenshots to official Hydra, at 1280×720 for an
account without a subscription and 1920×1080 for a subscriber. The 1080p tier
is part of Hydra Cloud, so an account that keeps its storage here instead can't
get it there.

This server keeps the sharper copy instead. It does not replace anything:

- **Upload.** After the 720p screenshot is on official Hydra, the launcher
  uploads a 1080p copy here, attached to the official screenshot's id. It is
  best-effort and never delays or fails the official upload.
- **Display.** When the launcher shows a screenshot it asks this server which
  of the listed ones have a copy, and uses the 1080p image where there is one
  and official's image where there is not. A subscriber's screenshot, a friend
  on another server, or an upload that never got here all fall back quietly.
- **Only the uploader writes.** A copy is keyed by its owner and the official
  screenshot id, and a lookup names both, so one member cannot plant a picture
  under another member's screenshot.
- **Official's decisions still apply.** The launcher only swaps in a copy for a
  screenshot official actually returned an image for, and never for one it
  blocked, so a copy can't reveal what official withheld. Deleting the
  screenshot on official Hydra deletes its copy here.
- **Visibility follows the screenshot.** The copy records the screenshot's
  visibility and the launcher mirrors changes to it. A `PRIVATE` copy is handed
  only to its owner; `FRIENDS` reads as "members of this server", as for
  souvenirs, because the official friend graph isn't visible from here.
- **Reach.** Only launchers pointed at this server see the 1080p copy. Everyone
  else sees official's 720p.

Copies count against the owner's quota: checked when the upload slot is given out, and
again when the copy is saved, against the size that actually landed (what does not fit
is deleted, and a copy that replaces another only pays the difference). They are listed
under their own area on the
*Storage* screen, can be purged per user from the panel, and are served from
`GET /images/screenshots-hd/…` under an unguessable name like the other images.
Advertised as `screenshots-hd`.

#### When a copy does not arrive

The panel's **Events** screen records every step, under the `hd_screenshot.`
family (filter by it, or by user):

| Event | When |
| --- | --- |
| `hd_screenshot.upload_started` | A launcher was given a slot to upload to. A *warning* when the address it was told to use can't work (see below). |
| `hd_screenshot.uploaded` | The copy was saved: size, dimensions, visibility. |
| `hd_screenshot.upload_refused` | The slot was refused — unsupported format, no size, too large, quota full — with the reason in plain words. |
| `hd_screenshot.upload_failed` | The copy did not arrive. Written by the server when the launcher asked to save an image that never reached storage, and by the launcher itself (below) for everything the server can't see. |
| `hd_screenshot.deleted` | A copy was deleted. |

Each is a short title; open the row for the description, which says what
happened and what to check.

A *started* with no *uploaded* after it means the launcher got its slot and
never completed. The server can't see why — a launcher that can't connect never
makes a request — so the launcher says so: `POST
/profile/hd-screenshots/{screenshotId}/failure` takes the step it stopped at
(`read`, `compress`, `upload-url`, `upload` or `save`), the error and the
address it was sending to, and records it as an `upload_failed` event. It is
best-effort, bounded to 120 reports per account per hour, and never carries the
signed upload path. A server without it answers 404 and the launcher carries on.

A common cause of an upload that never connects is
`HYDRA_SERVER_PUBLIC_URL`: every upload address is built from it, so it has to
be one the launcher's machine can reach. Left unset it defaults to the bind
address (`http://0.0.0.0:8788`), which no client can connect to. The server says
so at startup (`HYDRA_SERVER_PUBLIC_URL: …`) and again in the event above.

On start the server creates every storage folder (`cloud-saves`, `artifacts`,
`emulation-saves`, and `images/` with `artwork`, `avatars`, `banners`,
`screenshots-hd`, `souvenirs`) so the layout is there before the first file of
each kind lands, and a data directory it can't write to fails at start with the
path in the error.

### Capabilities

`GET /capabilities` (unauthenticated) reports what this build supports:

```json
{
  "name": "hydra-server",
  "version": "5.0.2",
  "launcher": { "minimum": "4.4.0", "recommended": "5.0.3", "floor": "4.4.0" },
  "features": ["cloud-saves-v2", "cloud-saves-v2-epic", "cloud-saves-v2-recompilation", "souvenirs", "screenshots-hd", "launcher-5", "..."]
}
```

The launcher checks this before enabling a feature whose endpoints might not
exist here yet — upstream keeps adding subscription-gated features that get
routed to whichever cloud server is configured, and without this the only
symptom would be a 404 in the middle of a sync. `features` is the contract to
match on; `version` tracks the launcher release this server targets and is for
display and support.

Launcher 5.x also depends on fixes this server has from 5.0.2 on, advertised
together as `launcher-5`: stable cloud-save snapshot ids and a 409 on a commit with a
stale base, `fileName` as `""` (never null) for an unfinished emulation save,
download-source deletes that read `all` and `downloadSourceId`, and the
souvenir repairs (a game key filled in, the list filled from the catalogue,
`removeSouvenirs` on an achievement reset). Without `launcher-5` (a 4.4.x
server) the launcher holds cloud saves, emulation saves, download sources and
souvenirs back and says the server needs an update.

#### Launcher versions

`launcher` says which launchers this server asks to update. A client that
doesn't know the field ignores it, and a server that doesn't send it has no
launcher requirement.

- `minimum` — launchers older than this are not served correctly by this
  server, in the operator's judgement, and are told to update
  (`HYDRA_LAUNCHER_MINIMUM`). With none configured it reports the floor, but
  `/health` (below) warns no one: upgrading the server alone never cuts a
  launcher off.
- `recommended` — optional; launchers older than this should update soon, a
  soft note (`HYDRA_LAUNCHER_RECOMMENDED`). Never below `minimum`, and absent,
  not `null`, when unset.
- `floor` — the oldest launcher this server build serves correctly, built in:
  **4.4.0**. The fork's self-hosted launcher releases are the 4.4.x line and
  5.x, the end-to-end harness runs against 4.4.x launchers, and every endpoint
  and wire format a 4.4 launcher uses is still served (the 5.x work only added
  to them). Nothing older has been checked against this build. Older fork
  launchers (4.1.x, 4.2.0) still talk to it; the floor is a line below which
  nothing is promised, not one below which something was removed.

Versions compare as `major.minor.patch`. A leading `v` is allowed and a
pre-release or build suffix is ignored (`5.0.3-beta.1` counts as `5.0.3`);
anything that doesn't parse is "unknown" and is never warned about or blocked.
The values follow the admin panel live, without a restart.

**Older launchers.** Launchers that predate this object (every 4.x, and 5.x
builds before the version check) only show `/health`'s `status`. So a request
whose `User-Agent` is `Hydra Launcher v<version>` with a version below a
configured `minimum` (`HYDRA_LAUNCHER_MINIMUM` or the panel), and which does
not send `X-Hydra-Compat`, gets an English sentence there instead of `"ok"`:

```json
{ "name": "hydra-server", "status": "Update Hydra: this server needs launcher 5.0.3 or later (you have 4.4.1)", "version": "5.0.2" }
```

Those launchers show it as a yellow "degraded" pill with the sentence in its
tooltip. The response is still `200`, but **it is not a soft note for them:
it cuts them off.** Every fork 4.x release (4.1.x, 4.2.0, 4.4.0–4.4.3) treats
any `status` other than `"ok"` as a failed probe and drops the server's
capabilities, so every self-hosted feature gated on them — cloud saves, hidden
games, achievements, HD screenshots and the rest — switches off, and souvenir
uploads and profile souvenir lists go to official Hydra instead of this server.
5.x launchers before the version check do the same after a restart (they only
keep features this server already gave them in that run). It lasts until they
update. Raise the minimum only once your members can update; the panel repeats
this warning next to the field.
Launchers that read `launcher` send `X-Hydra-Compat: 1` and always get `"ok"`,
as do monitors, curl and anything else without the launcher's `User-Agent`.

**The floor and its override.** The minimum can't be set below the floor from
the panel: saving it is refused with the reason. *Allow launchers below the
server's floor* (`HYDRA_LAUNCHER_ALLOW_BELOW_FLOOR` in the environment) lifts
that, at a cost: launchers older than the floor are no longer told to update,
and **may fail silently** — cloud saves, download sources and other features.
While the minimum sits below the floor, the Settings screen shows a red
*Floor overridden* line, the server logs a warning at startup, and the change is
recorded in the history as `admin.launcher.floor_overridden` (a warning, so
webhooks see it; `admin.launcher.floor_restored` when it ends). *Reset to
environment* clears a panel override; an override set in the environment
(`HYDRA_LAUNCHER_ALLOW_BELOW_FLOOR` with a low `HYDRA_LAUNCHER_MINIMUM`) stays
until the server restarts without those variables, and the red line says so.
The panel stores only the launcher values you change, so saving another
setting never copies the environment's launcher values into overrides. A `HYDRA_LAUNCHER_MINIMUM` below the floor
without the override variable is raised to the floor, with a startup warning.

## Releasing

Docker images are published to `ghcr.io/gameonedev/hydra-server`

## Notes

- Put the server behind HTTPS (Caddy, nginx, Traefik) before exposing it to the
  internet — save bundles and tokens travel over this connection.
- Back up the data dir; it contains everything.
