# Product

<!-- impeccable:product-schema 1 -->

## Platform

desktop

## Users

The primary user is a Genshin Impact player on a computer (macOS or Windows) who is
following collectibles while playing. They want HoYoLAB interactive-map pins shown at
the right places on the game's own map — the big map and the small minimap — without
leaving the game to check a browser map. (Confirmed by the project owner.)

## Product Purpose

Genshin Overlay places HoYoLAB markers directly over the game itself, in real time,
so a player can see what to collect nearby, mark items collected or favourite, and
keep playing. Success means the pins are trustworthy: a pin is shown only at a
confirmed position, and hidden rather than shown wrong when recognition is unsure.
Progress is kept in separate local profiles (one person's save at a time), and can
optionally sync with the player's HoYoLAB account through the app's built-in
HoYoLAB manager window and logged-in map page session.

## Positioning

Unlike opening the HoYoLAB interactive map in a side browser window, Genshin Overlay
reads the game window on screen (live screen capture), works out which map and floor
it is and where the player is, and draws HoYoLAB pins over the game's own big map
and minimap while the player explores. Markers can be toggled in-game, and the
minimap view keeps tracking the player as they move through the world.
(Confirmed by the project owner.)

## Operating Context

- The game runs in a window or borderless window (not exclusive fullscreen) on
  macOS or Windows; on macOS it may run under Wine.
- The player alternates between the big map (opened in-game) and world exploration
  with the minimap visible, adjusting settings in a separate settings window.
- Capture is per selected game window: macOS 14+ continuous capture by default;
  Windows tries capturing the selected window only, then falls back to screen
  compositing. macOS screen-recording permission is required.
- The overlay must not steal focus or clicks by default: ordinary clicks pass
  through to the game, and overlay interaction happens only with a held modifier
  combination (default Shift on the big map; Alt on the minimap), or in an explicit
  click mode on Windows.

## Capabilities and Constraints

- Local-first data: profiles (collected/favourite marks, filters, display settings,
  undo history) are stored per profile in a local SQLite database
  (`~/.genshin-overlay/genshin-overlay.sqlite3`); profiles can be exported/imported
  as JSON and the whole database backed up. Capture target and global shortcuts are
  shared across profiles.
- Pins hide while the map is being panned/zoomed until the view is stable, hide
  when map/floor/position recognition is uncertain, and are excluded where they
  would overlap game UI or the overlay panel.
- HoYoLAB login happens inside the app's dedicated HoYoLAB manager/map window,
  which loads the official HoYoLAB page in an isolated app partition. The page
  adapter runs inside that page; cookies, tokens, and passwords are never passed
  to the renderer or stored by it. HoYoLAB sync is per local profile and never
  silently overwrites local progress.
- Core marking works without a network connection: HoYoLAB marker icons are bundled
  locally (prepared ahead of time, up to 128px) and shared per marker kind.
- Map-icon calibration pairs are stored locally only and never sent over the network.
- Korean wording stays as the app's language.
- Platform caveats future work must respect: on Windows the game may run elevated,
  which blocks input detection for non-elevated processes (run the app elevated or
  use click mode); on macOS, capture/activation failures must surface in the
  settings window and stop click reception rather than fail silently.
- Undecided: no accessibility standard or specific user inclusion needs have been
  established yet.

## Brand Commitments

- Name: Genshin Overlay.
- Korean-language UI wording.
- HoYoLAB's original marker icons are the marker artwork, bundled locally.

## Evidence on Hand

- `app/README.md` — development runbook: how to start, capture, markers, minimap
  tracking, profiles, in-app HoYoLAB manager/map sync, and Windows/macOS caveats.
- `app/package.json` — Electron + React + PixiJS renderer with a Python recognition
  engine; settings (control) and overlay windows under `app/src/`.
- `app/engine/` and `app/game-data/` — map/floor recognition and bundled map data.
- No testimonials, pricing, benchmarks, or deployment claims exist; do not invent any.

## Product Principles

1. Trustworthy over present — hiding a pin is better than showing it in the wrong place.
2. Stay in the game — the overlay works over the game without stealing focus or ordinary clicks.
3. Local-first and private — progress and credentials stay under the player's control on their own computer.
4. Core use works offline — marking and tracking must not depend on a live network connection.
