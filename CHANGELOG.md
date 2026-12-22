# Changelog

## Unreleased

- Serve a homepage at `/`. Its *Add to Hydra* button (`hydralauncher://self-hosted?url=…`) opens the launcher's self-hosted settings with this server's public URL filled in and tested; the player still presses Save. It also shows the address to copy, and links the portal and admin panel. The admin sidebar and the portal link back to it.
- Redesign the admin panel, the user portal and the homepage as one product: a calm neutral look in light and dark, game artwork where games are the subject, readable tables, and layouts that work on a phone.
- Fix the panel and the portal rebuilding the whole page, and jumping to the top, whenever something was sorted, filtered, opened, saved or reloaded. Updates happen in place and keep the scroll position, the focus, open rows, typed text and unsaved edits; Back returns to where you were.
- Ask before leaving *Settings*, a user's page, a webhook or a task with unsaved changes, also when signing out, reloading or closing the tab.
- Name downloads from the panel and the portal after what is in them, like `Hades (Before the boss).tar`. They were saved under a long random token.
- Open the portal's sign-in screen, with the reason, when a portal link has expired. It ended on a bare error.
- Show how many achievements a game really has. Launchers sync only the unlocked ones, and that list was counted as the total, so every game looked finished. The server now asks Steam for the total of each Steam game (`api.steampowered.com`, only the app ID is sent) and checks again every week; a game without a known total shows just the number unlocked.
- Find users by their handle in *Saves* and *History*; the search only knew display names.
- Say in words what starts a task ("when an event about cloud saves is recorded") and what was deleted from an account. History showed internal names.
- Warn a player who deletes the last cloud save of a game, and stop promising that a newer one stays when there is none.
- Keep an upload that finished after the list was loaded when it is deleted as an unfinished one, in the panel and the portal, and read the list again.
- Sort table columns from the keyboard, keep the *Columns* menu open while choosing, and report every failed action (a failed *Block* said nothing before).
- The panel's sign-in says when the password is wrong instead of "Session expired".
- Alerts on the Overview are ordered by severity and link to the task or screen that fixes them; a failed scheduled task opens its own log.
- Write task and restore summaries with real plurals ("Pruned 1 event" instead of "Pruned 1 event(s)"), and give every task a plain name and a one-line description.
- Stop telling a player who reported their souvenir: the portal's activity feed included the reporter's ID and what they wrote.
- Keep webhook addresses, which hold the secret for Discord and Slack, out of History. Entries name the webhook by its label or host, and addresses already recorded are removed when the server starts, also from the log of a task that such an event started. Backups made before this still contain them.
- Fix *Games* failing with an error when sorted by name, and list every game the server holds something for: emulation saves, souvenirs, achievements and older versions were missing.
- Fix a computer showing its console as its platform after an emulation save.
- Show the three most played games of a day on the playtime charts, in the panel and the portal.
- Keep a game's name when refreshing its metadata fails; only the cover was kept.
- Let *Storage* delete a leftover souvenir image; it was always reported as still in use.
- Count only uploads in the Overview's *Uploaded* chart. Downloads and deletions were added to it.
- Say "in total" only next to totals: the playtime figure now matches the year of days beside it, with older playtime on a line of its own.
- Leave resolved reports out of the number shown on a reported souvenir.
- Keep the failure count of a webhook that switched itself off when a test to it succeeds, so the panel still says why it is off.

## 4.4.1 - 2026-12-04

- Improve SQLite startup reliability with a single pooled connection and longer connection and busy timeouts.