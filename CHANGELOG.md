# Changelog

## Unreleased

- Add `GET /connect`, a launcher setup page to share with players. Its *Open in Hydra* button (`hydralauncher://self-hosted?url=…`) opens the launcher's self-hosted settings with this server's public URL filled in and tested; the player still presses Save. The admin panel and the user portal link to it.

## 4.4.1 - 2026-12-04

- Improve SQLite startup reliability with a single pooled connection and longer connection and busy timeouts.