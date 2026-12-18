# 0054. Universe's game archive from GitHub releases, in verified parts

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** maintainer
- **Scope:** Game version and download (`main/services/gameRelease.ts`,
  `main/services/download/`), the release workflow of `DyingStar-game/DyingStar`
- **Builds on:** [ADR 0036](./0036-pause-resume-cancel-download.md) (pause, resume),
  [ADR 0039](./0039-slow-download-reconnect-and-game-version-refresh.md) (slow connections),
  [ADR 0047](./0047-disk-full-during-install.md) (disk space)

## Context

Universe's releases are published on <https://github.com/DyingStar-game/DyingStar/releases>. GitHub
refuses a file of 2 GiB or more, and the archive is already 1.6 GB: it will be cut into parts. The
same repository also publishes the QGIS plugin and old test builds, so GitHub's "latest release"
is not the game's latest version.

## Options considered

How the archive is cut:

1. **Raw split** (`split`): the parts put end to end are the archive, unchanged.
2. **Several independent ZIPs.** The Linux executable alone is 1.63 GB compressed: one entry can
   outgrow a part.
3. **Multi-volume ZIP or 7z.** `node-stream-zip` (ADR 0049) does not read them.

## Decision

We take option 1, with a manifest. One archive per OS, in the current format.

### What a release holds

- Parts of 1800 MiB named `<archive>.part000`, `<archive>.part001`…, even when there is only one:
  `split -b 1800M -d -a 3 "$ARCHIVE" "$ARCHIVE.part"`.
- `manifest.json`, **uploaded last**: without it, a release in parts is still being published.

```json
{
  "version": "1.0.0",
  "platforms": {
    "linux": {
      "archive": "DyingStar-linux-v1.0.0.zip",
      "size": 0,
      "sha256": "<whole archive>",
      "parts": [{ "url": "<https url>", "size": 0, "sha256": "<part>" }]
    }
  }
}
```

Platforms are `linux`, `windows` and `macos`; the order of `parts` is the order of the archive.

- As long as the archive is under 2 GiB, the single ZIP is published too.

### How the launcher picks a version

- Main lists the repository's releases and keeps those tagged `v<semver>`, not marked as a
  pre-release, with an archive for the player's OS; the highest version wins. The version is the
  tag without its `v`, the same as in the archive's `version.json`.
- Versions follow semantic versioning: `0.1.0-alpha.1` < `0.1.0-beta.1` < `0.1.0`. The testing
  build ids (14 digits) are compared as before.
- The answer is reused for 5 minutes, and the last one is kept when GitHub does not answer: it
  allows 60 requests an hour per IP address without a token.

### One download path

Every archive is described as `{ version, size, sha256, parts }`, then downloaded the same way:

- **with a manifest**, as it says;
- **a release without one** (`v0.1.0-alpha.1`): its single ZIP as one part, with the size and
  SHA-256 GitHub gives for the file;
- **Testing**: its URL as one part, size and SHA-256 unknown, so not checked.

Steps, in the install folder:

1. Each part is streamed to disk (`__game_download.<env>.part000`…), with the pause, resume and
   reconnection of ADR 0036 and 0039.
2. Its size and SHA-256 are checked. A wrong part is downloaded again, alone, at most twice.
3. The parts are put together: the first one becomes the archive, the others are appended in a
   stream and deleted one by one. The number of parts already in is recorded, so an interrupted
   step resumes by cutting off what was half appended.
4. The whole archive's SHA-256 is checked before extraction; a wrong one is deleted.

The player can pause or cancel until extraction starts. Besides what is left to download, the disk
needs room for the biggest appended part. The record kept beside a download holds its description: a
resume works while GitHub does not answer, and starts over when the version changed. A testing
download paused by an older launcher is converted.

## Consequences

- Universe can be installed from the current release, before the game's workflow is changed.
- Launchers before this one never read these releases: the single ZIP is only for the transition
  the maintainer wants, and for players downloading by hand.
- A damaged download is found before the installed game is touched.
- Checking reads the files again: a few seconds per part.
- Publishing a release with a lower version does not roll players back: the faulty release must be
  deleted, and players already on it keep it until a higher one.
