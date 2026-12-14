# Cloud Save V2 end-to-end check

`cargo test` covers the wire shapes in isolation. This harness goes further: it
drives a **running** server through a full sync and validates every response
with the launcher's *own* validators, imported straight from the Hydra checkout.
If upstream tightens `cloud-save-contract.ts`, this catches it.

It is not part of `cargo test` — it needs a live server and a Hydra checkout —
so run it by hand when touching `src/cloud_saves.rs` or `src/storage.rs`.

> **Launcher 5 (the Rust rewrite).** These tests import the launcher's
> TypeScript modules (`src/main/services/...`), which exist only up to the
> 4.4.x launcher (fork tag v4.4.3, or a `release/v4.4.x` branch). Run them
> against such a checkout to keep v4 launchers covered. The 5.x launcher
> has no `src/`: its harness is Rust, `#[ignore]` tests that drive its own
> crates against this server (see "Launcher 5" below).

## Running it

1. Start a stub of the official Hydra API (it only has to answer
   `/profile/me`, which is how this server validates launcher tokens — the
   bearer token becomes the user id, and `bad` is rejected):

   ```bash
   node tests/e2e/stub-official-api.mjs
   ```

2. Start the server against that stub, on a scratch data directory:

   ```bash
   HYDRA_SERVER_BIND=127.0.0.1:8799 \
   HYDRA_SERVER_PUBLIC_URL=http://127.0.0.1:8799 \
   HYDRA_SERVER_DATA_DIR=/tmp/hydra-e2e \
   HYDRA_OFFICIAL_API_URL=http://127.0.0.1:9911 \
   HYDRA_SERVER_SECRET=test-secret-for-e2e \
   cargo run
   ```

3. Copy the test into the launcher's cloud-save directory and run it there —
   the relative imports resolve against the launcher's own modules:

   ```bash
   cp tests/e2e/cloud-save-v2.test.ts \
     ../hydra/src/main/services/cloud-save/__e2e.test.ts
   cd ../hydra
   node --import ./scripts/register-ts-node.mjs \
     --test src/main/services/cloud-save/__e2e.test.ts
   rm src/main/services/cloud-save/__e2e.test.ts
   ```

Start from an empty `HYDRA_SERVER_DATA_DIR`: the first test uploads at
`baseVersion: 0`, which only holds when the game has no snapshot yet.

`hd-screenshots.test.ts` runs the same way, from `src/main/services/screenshots/`.
Its second half reads the admin panel's history, so start the server with
`HYDRA_ADMIN_PASSWORD=...` and pass the same value as
`HYDRA_E2E_ADMIN_PASSWORD`; without it those checks are skipped.

`cloud-save-state-metadata.test.ts` runs the same way, against the same server
(it uses its own game and user). It checks that an emulator save state's
`stateMetadata` survives the round trip — needed from launcher 4.1.6, whose
validators reject any key they don't expect on the files they read back.

## Launcher 5

Start the stub and the server as in steps 1 and 2, with
`HYDRA_AUTO_DELETE_SAVES=false` on the server (the Cloud Save Manager test
needs the save a commit replaces to be kept), then, from the launcher
checkout:

```bash
HYDRA_E2E_SERVER=http://127.0.0.1:8799 \
HYDRA_E2E_OFFICIAL=http://127.0.0.1:9911 \
cargo test -p hydra-core -p hydra-cloud-save -p hydra-emulators \
  --test self_hosted_e2e -- --ignored --test-threads=1
```

Each test signs in as a new user (a JWT-shaped token, whose `userId` the
stub reads), so the data directory needn't be empty. They cover a cloud
save v2 snapshot keeping its id across commits (and refusing a stale base
version), its restore manifest and download, the Cloud Save Manager
(restoring and deleting kept versions, deleting the current save, and
unpinning and deleting a v1 backup), an emulation save's round trip,
download sources, and a server 401 never signing the user out. The
launcher's setup is in `crates/hydra-core/tests/support/self_hosted_e2e.rs`.

## What it covers

- `prepare-snapshot` responses pass `validatePrepareResponse`, including the
  base64-of-raw-digest `x-amz-checksum-sha256` header
- identical blobs under different identities share one upload URL
- `snapshots` passes `validateRemoteSnapshotSummary`
- the restore manifest passes `validateRestoreManifest`
- downloaded bytes hash back to the manifest hash
- unchanged files come back as `skip` on re-upload
- a stale `baseVersion` is refused with 409 rather than clobbering
- snapshots and blobs are scoped per user
- an upload whose bytes don't match the declared SHA-256 is refused
- committing without uploading fails
- deleting a save garbage collects its blobs

## HD screenshot copies

`hd-screenshots.test.ts` checks the 1080p screenshot copies the same way, against
the same running server (steps 1 and 2 above). It runs the launcher's own
`uploadHdCopy` for the upload and its own `collectHdScreenshotRefs` and
`applyHdScreenshotCopies` for the display side, so it fails if either stops
agreeing with this server about paths, field names or response shapes. Copy it
next to those modules:

```bash
cp tests/e2e/hd-screenshots.test.ts \
  ../hydra/src/main/services/screenshots/__e2e.test.ts
cd ../hydra
node --import ./scripts/register-ts-node.mjs \
  --test src/main/services/screenshots/__e2e.test.ts
rm src/main/services/screenshots/__e2e.test.ts
```

Only the network calls are written out in the test, and they must stay the ones
`screenshot-hd-copies.ts` makes. It uses its own users and screenshot ids, so
the data directory need not be empty.

What it covers:

- the `screenshots-hd` capability the launcher gates on is advertised
- an upload by the launcher's uploader is accepted, and the exact bytes come
  back from the public image URL
- a listing has the copy swapped in for another member, and a screenshot with no
  copy keeps official's image
- one member cannot be handed another member's copy of the same screenshot id
- a `PRIVATE` copy is only handed to its owner
- a screenshot with no copy answers `404` to a visibility change and `200` to a
  delete, which is what the launcher relies on to mirror every change
- an unauthenticated caller is refused
- deleting removes the copy and its file

## Recompilation cloud saves

`cloud-save-recompilation.test.ts` checks Cloud Save V2 for recompilations (launcher
4.4.0), against the same running server. A recompilation is a PC port of a
LaunchBox game, and its saves must stay apart from the emulator's: the launcher
sends the port as `shop=launchbox` with the LaunchBox id as `objectId` and the
port as a separate `recompilationSlug`. The test uses the launcher's own payload
builder, list query, delete URL and strict manifest validator, so it fails if the
launcher and the server stop agreeing on how a port is told apart. Copy it into
the launcher's cloud-save directory, as for the Cloud Save V2 test:

```bash
cp tests/e2e/cloud-save-recompilation.test.ts \
  ../hydra/src/main/services/cloud-save/__e2e.test.ts
cd ../hydra
node --import ./scripts/register-ts-node.mjs \
  --test src/main/services/cloud-save/__e2e.test.ts
rm src/main/services/cloud-save/__e2e.test.ts
```

It uses its own user, so the data directory need not be empty. What it covers:

- the payload the launcher builds carries the LaunchBox id and the slug, not the
  composite key
- the server advertises every capability the launcher requires before it syncs a
  port (`cloud-saves-v2-recompilation`)
- a port and the game it ports each commit a first version, neither moving the
  other, and each listing returns only its own save
- the restore manifest hands the slug back, the launcher's strict validator
  accepts it and rebuilds the port's id, and a plain game's manifest is unchanged
- deleting a port's saves with the launcher's own URL leaves the emulator's
