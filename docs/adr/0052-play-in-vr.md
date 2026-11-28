# 0052. Play in VR from the action bar

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** maintainer
- **Scope:** Game launch (`main/services/game/`, `game:launch`), game store, home action bar
  (`organisms/universe/GameActionBar`), `ui/button-group`
- **Extends:** [ADR 0035](./0035-home-hero-and-action-bar.md) (one 280 px main action),
  [ADR 0003](./0003-process-boundaries-ipc.md) (main decides what it runs)

## Context

The game can start in VR: it reads `--xr-mode on` on its command line. Players with a headset had
no way to pass it from the launcher, which always spawns the executable with `--token=<jwt>` only.
The action bar has one main action, 280 px wide (ADR 0035); a VR launch is a second way to play,
taken from the same place.

## Options considered

1. **A separate VR button beside Play** — clear, but a third large button in the bar, and the main
   action no longer has one width.
2. **A VR icon button (56 px, like ⚙)** — compact, but next to the files button it reads as a
   setting, not as a way to play.
3. **Play split in two: `[ ▷ PLAY │ VR ]`** — the main action keeps its 280 px; both ways to play
   are one block, disabled and enabled together.
4. **A persisted "VR mode" setting** — one Play button, but the choice hides in a panel, and a
   player who switches often has to go there each time.

## Decision

We will split the main action when it is Play (states `play`, `launching`, `checkingSession`):
a shadcn `ButtonGroup` (ADR 0027) 280 px wide, Play filling the space, VR keeping its own width,
with a "Play in VR" tooltip. Other states keep the single 280 px button.

- A click on VR goes through the same launch as Play: the latest version read again and an
  outdated client refused (ADR 0039), a fresh token, the launcher minimized (ADR 0045). The only
  difference is `--xr-mode on` after `--token=<jwt>`.
- Both halves are disabled together; only the clicked one shows the spinner (ADR 0018).
- The renderer sends `{ vr: boolean }` on `game:launch`; main builds the arguments
  (`gameArgs`) and takes anything other than `vr: true` as a flat launch. The renderer never sends
  raw command-line arguments (ADR 0003).
- No VR preference is stored: each click chooses.

## Consequences

- The game must accept `--xr-mode on`; without a headset, what happens is the game's concern.
- Another launch mode would be a new field of `LaunchOptions` and, if it needs a button, a new
  decision on the action bar's room.
