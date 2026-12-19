# 0055. Five status components, two of which make a universe unavailable

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** maintainer
- **Scope:** Status (`main/services/gameStatus.ts`, `hooks/status/`, `ServerStatusLink`,
  `lib/gameAction`)
- **Builds on:** [ADR 0025](./0025-tanstack-query-server-state.md) (queries),
  [ADR 0045](./0045-friends-presence-and-polling-while-playing.md) (no polling while playing)
- **Supersedes in part:** [ADR 0035](./0035-home-hero-and-action-bar.md) (Play needs `online`),
  [ADR 0043](./0043-sign-in-server-availability-and-discord-app.md) (a request and an IPC call of
  its own for the sign-in server)

## Context

The status page (Cachet) now follows each universe through six components: game server, sign-in,
game services, voice chat, text chat and administration. The home page showed the game server only,
and Play needed it fully operational: a partial outage, or a status page not answering, stopped
players who could have played.

## Options considered

The block at the bottom left of the home page, 104 px high:

1. **Five rows**, without a summary.
2. **A summary line, then the components in two columns.** The maintainer's choice (2026-12-18).
3. **A summary line, then five dots** named in a tooltip.

## Decision

- **Five components** are shown for the active universe: game server, sign-in, game services, voice
  chat, text chat. Administration is for the team and is left out. Their ids are in
  `main/config/api.ts`, each overridable by a `VITE_STATUS_*` variable.
- **The summary line** reads "Available", "Unavailable" or "Status unknown", with the number of
  players, and opens the status page. Each component has its coloured dot and its name, and its
  state in a tooltip.
- **Unavailable means** the game server or the sign-in server is in a **major outage** or **under
  maintenance**. Only that blocks Play. Any other state, and the three other components, inform
  without blocking, and so does a status page that does not answer.
- **One read:** `game:get-status` gives the five components and the players of a universe. Both
  universes share one request for the components (the status page allows 60 a minute). It replaces
  `game:get-server-status` and `env:check-auth-availability`; the kept session is still restored
  when the sign-in server comes back (ADR 0043).
- **Players:** each universe has its metric (1 for Universe, 2 for Testing). A last point older than
  15 minutes is not a number of players any more: it is not shown.

## Consequences

- A player can try to play during a partial outage, and the game then tells what does not work.
- Universe shows no number of players until the monitoring sends points to its metric: the last one
  is from May 2026. It will show without a new launcher.
- A component recreated on the status page has a new id, hence a new launcher release.
