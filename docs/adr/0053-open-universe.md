# 0053. Universe opened: its own servers, the last universe remembered, one game folder each

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** maintainer
- **Scope:** Configuration (`main/config/api.ts`, `.env`), `stores/env`, game folder
  (`main/services/game/paths.ts`), `files:progress`
- **Builds on:** [ADR 0004](./0004-two-game-environments.md) (two environments),
  [ADR 0005](./0005-keycloak-pkce-authentication.md) (sign-in),
  [ADR 0007](./0007-social-player-side.md) (social),
  [ADR 0038](./0038-keep-player-files-on-update.md) (player's files kept)
- **Supersedes in part:** [ADR 0004](./0004-two-game-environments.md) (every host derived from the
  API base, availability read from `/version` only)

## Context

The game's first production release (`v0.1.0-alpha.1`) is out, and the production Keycloak,
`social` service and status components are up. In the launcher, Universe was off:
`VITE_API_BASE_UNIVERSE` is empty, and everything (sign-in, status, version, archive) was derived
from it. Production has no API serving `/version`, and its hosts do not follow the testing ones:
Keycloak is `auth.dyingstar-game.com`, not `auth-preprod.…`.

Opening it also makes both universes usable side by side for the first time:

- both installed the game into `<install folder>/DyingStar` and downloaded into the same temporary
  file: with the same install folder, one overwrote the other;
- `files:progress` did not say which universe it was about, so two installs mixed their bars;
- the launcher always opened on Universe Testing, whatever the player used last.

## Options considered

Game folders, when the player picks the same install folder for both:

1. **One subfolder per universe**, moving an existing testing install. The maintainer's choice
   (2026-12-18).
2. **Testing keeps `DyingStar`, Universe gets another name.** Nothing to move, but the main name
   stays with the test server.
3. **Refuse the same install folder.** Simple, but a constraint the player has to understand.

## Decision

- **Each host has its own variable.** `VITE_AUTH_BASE_*` is the Keycloak of a universe (Testing
  falls back to the host derived from its API base), `VITE_STATUS_PAGE_*` the status page, for its
  link and its API, `VITE_SOCIAL_BASE_*` the `social` service, now with a production default.
- **Universe is available** when the status page or the game's GitHub releases
  ([ADR 0054](./0054-game-archive-from-github-releases.md)) answer: an installed game stays
  playable when one of them is down. Testing keeps its `/version` check.
- **Opening universe:** Universe by default, then the one the player used last
  (`stores/env`, persisted as `dyingstar-env`; an unknown value falls back to Universe).
- **One game folder per universe:** `<install folder>/DyingStar` for Universe
  (`VITE_GAME_INSTALL_SUBDIR`), `<install folder>/DyingStar-Testing` for Universe Testing
  (`VITE_GAME_INSTALL_SUBDIR_TESTING`).
- **An existing testing install is renamed**, with the player's files in it: when `DyingStar`
  holds a testing build (a 14-digit build id in its `version.json`; a release has a semantic
  version) and `DyingStar-Testing` does not exist. Its file list (ADR 0038) follows. When the
  rename fails (the game runs, on Windows), Testing keeps using the old folder, the rename is tried
  again later, and Universe refuses to install there meanwhile.
- **Temporary download files** carry the universe's name, and `files:progress` carries `env`.

## Consequences

- Current players land once on Universe, not installed, after this update; their testing install is
  one click away and is remembered from then on.
- A new host means a new launcher release, as before (ADR 0004).
- `.env` is versioned and is what CI builds with, unlike what ADR 0004 says: a change to
  `.env.example` that matters in production goes into both.
- Both clients still share the game's own data folder (`app_userdata/DyingStar`: settings, shader
  cache), which belongs to the game.
