# 0056. Game updates download only what changed

- **Status:** Accepted
- **Date:** 2027-01-01
- **Deciders:** maintainer
- **Scope:** Game update (`main/services/download/`), the archives published by
  `DyingStar-game/DyingStar`
- **Builds on:** [ADR 0036](./0036-pause-resume-cancel-download.md) (pause, resume),
  [ADR 0038](./0038-keep-player-files-on-update.md) (player's files),
  [ADR 0039](./0039-slow-download-reconnect-and-game-version-refresh.md) (slow connections),
  [ADR 0047](./0047-disk-full-during-install.md) (disk space),
  [ADR 0054](./0054-game-archive-from-github-releases.md) (releases in parts)

## Context

Every update downloads the whole archive: 1.66 GB for v0.1.0, 3.12 GB for the testing build of
2026-12-31. Little changes from one version to the next: between v0.1.0-alpha.2 and v0.1.0-rc.1,
571 of the 7,438 resources of the game's `.pck`, 130 MB of 2,070 MB. A player may be several versions
late.

## Options considered

1. **Godot's patches** (`--export-patch`). Each version adds a patch to load over the others, in
   order. The game has to load them itself, after its first scripts; they leave out the executable
   and the libraries; the more patches, the longer the loading.
2. **A binary patch per pair of versions** (xdelta). One file per version a player may come from, or
   a chain of them.
3. **Compare the installed game with the latest version**, and take the missing pieces out of the
   archive already published. One comparison, whatever the version installed; nothing more to
   publish than an index.

## Decision

We take option 3.

### What is published

The archive stays a ZIP any tool can read. Inside, each resource of the `.pck` is compressed on its
own, so it can be read with an HTTP range request. Its index, `<archive>.index.json.gz`, gives for each
file its size and SHA-256, and for each of its segments the size, SHA-256 and place in the archive, and
for a resource the MD5 that the `.pck` itself lists. The game's `tools/ci/pack_build.py` writes both.

- **Universe:** `manifest.json` (ADR 0054) names the index of each platform's archive, with its SHA-256.
- **Testing:** the index is beside the ZIP.

### How an update goes

1. The installed files are compared with the index. The resources of the installed `.pck` are known by
   their MD5 and size, read from its own directory: any version works, those released before this
   change included, and those with the `.pck` inside the executable (Linux up to v0.1.0).
2. The missing segments are downloaded, close ones in one request, and checked one by one. Pause,
   resume, cancel and reconnection work as for a whole archive. What was received stays useful when
   a newer version comes out meanwhile.
3. The new files are built beside the game, from the installed bytes and the downloaded ones. Each
   piece, then each file, must have the SHA-256 of the index. A damaged piece of the installed game is
   downloaded again.
4. The new files replace the old ones, `version.json` last: stopped in between, the game still shows
   its old version, and the next update repairs it. Files the new version dropped are removed, the
   player's stay (ADR 0038).

### When the whole archive is downloaded

For a first install, without an index, when over 60 % of the archive is needed, when the disk has no
room for the new files beside the old ones, when the server does not send ranges, or when the archive and its
index do not match. A server that does not answer is not one of these: the update fails and can be
resumed, rather than starting a download of several GB.

## Consequences

- From v0.1.0-alpha.2 to v0.1.0 (Linux), 181 MB were downloaded instead of 1,660 MB, with requests
  grouped up to 512 KB apart. At the 128 KB kept since, the calculation gives 164 MB. 31 MB of it is
  the executable, which the test had rebuilt.
- The disk needs room for a second copy of the changed files, the `.pck` in practice, during the
  update.
- A resource that changed is downloaded whole.
- The game's import of 3D models is not reproducible yet: it changes up to 126 MB of files between two builds
  of the same commit.
- Building the files reads and checks the whole `.pck`: about 30 s for 2.2 GB on a 2012 processor.
- The launcher depends on the layout of a `.pck` (formats 3 and 4). If a later one cannot be read,
  nothing matches and the whole archive is downloaded.
