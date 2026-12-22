# Changelog

## Unreleased

- Serve a homepage at `/`. Its *Add to Hydra* button (`hydralauncher://self-hosted?url=…`) opens the launcher's self-hosted settings with this server's public URL filled in and tested; the player still presses Save. It also shows the address to copy, and links the portal and admin panel. The admin sidebar and the portal link back to it.
- Stop a scheduled task with an event trigger on `system.`, `admin.` or any event from starting itself again after every run. It now ignores the events its own run wrote; another task's runs still start it.

## 4.4.1 - 2026-12-04

- Improve SQLite startup reliability with a single pooled connection and longer connection and busy timeouts.