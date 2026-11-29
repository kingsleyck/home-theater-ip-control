# Theater UI

This directory contains the theater progressive web application (PWA) served to Safari on the LAN. A PWA is a web application with a manifest and icons so the phone can install it on the Home Screen and open it as a standalone app, without an App Store listing. Device I/O remains in Home Assistant scripts and integrations. Sample frames of this UI are in [`docs/screenshots/`](../docs/screenshots).

## Contents

| File | Role |
|------|------|
| `index.html` | Shell: activity mount, Settings, Xbox / Panasonic / Apple TV decks, device sheet, shutdown, volume |
| `styles.css` | Layout + tangible controls + themed docks (Ember / Void / Phosphor / Abyss) |
| `app.js` | Shell bootstrap, config-driven activities, volume, notices, Settings, pad scaling, render loop |
| `ha_client.js` | Home Assistant WebSocket connect/reconnect, auth handling (`auth_invalid`), entity diffing, service calls |
| `contracts.js` | Activity contract evaluation, settling/progress state, progress copy |
| `app_library.js` | Shared Xbox and Apple TV app catalog, favorites, blacklist, logo-normalized tiles |
| `sheets_core.js` | Shared sheet/pill/media helpers and `TheaterSheets[pill.id]` sheet dispatcher |
| `controls.js` | Immediate pointerdown, double-tap with keyboard activation, and iOS haptic switch overlay |
| `config.js` | Room `name`, shutdown copy, activities (`label` plus optional `tile`), scripts, helpers, pills (`label` plus optional `kicker`), role → entity map |
| `contracts.json` | Required versus warn state for Idle and each activity `label` |
| `sheets/` | Device detail modules registered on `TheaterSheets` by pill `id` |
| `serve.py` | Hardened HTTP server: static allowlist, `/auth.json`, 2 MiB `/media-art` proxy, atomic `/app-icon` cache, `POST`-only same-origin `/onkyo-osd` |
| `onkyo_osd.py` | Whitelisted eISCP Setup keys (the Onkyo integration has no OSD service) |
| `manifest.webmanifest` | Home Screen name and icons |
| `print-qr.html` | Printable QR that reads `publicUrl` from `/auth.json` |

## Home Assistant Interface

1. `serve.py` reads `../local.json` and serves `/auth.json` (`haUrl` and token). The token is not written into git.
2. `ha_client.js` opens the Home Assistant WebSocket, authenticates, subscribes to theater entities, and calls `script.turn_on` plus volume and remote services on that socket. After a phone or tablet lock or socket drop, it reconnects on its own; an **Offline** header button appears after several failed retries and can force a reconnect. If Home Assistant rejects the token (`auth_invalid`), automatic reconnect stops, **Offline** appears immediately, and `#banner` reports `"Home Assistant rejected the access token."` until the user retries.
3. `/media-art?src=/api/...` proxies Home Assistant `image/*` responses up to 2 MiB (rejecting control characters, `..`, and `//`) so the phone does not require a second CORS or auth path.
4. Onkyo Setup keys require `POST /onkyo-osd?cmd=…` from a matching `Origin`/`Host` (`GET` returns `405`, cross-origin returns `403`). `serve.py` sends one eISCP packet (serialized with a lock) to `osdHost`:`osdPort` from `local.json` and closes. A second eISCP client can drop the Home Assistant session; Resync reloads routing after the pill returns.
5. `serve.py` serves only allowlisted web asset suffixes (blocking `.py`, hidden files, and `/app-icon-cache*` on `GET` and `HEAD`), sends `immutable` caching on `?v=` versioned assets, and sends `no-store` on HTML, `/auth.json`, and unversioned files.

Command failures (pad keys, volume/mute, sheet controls, activity starts, app launches) appear in a floating `#notice` inside `.banner-slot` for 8 seconds without shifting controls; volume and mute failures always show `"Volume change failed."`. Default receiver volume arms only when the AVR powers on from `off` or `standby` (or when changed/reset in Settings), ignoring transient `unavailable` blips and re-arming if `volume_set` fails. Receiver states `on`, `playing`, `paused`, and `idle` are all treated as on. Status pills show a warning dot on `warming`, `cooling`, `unavailable`, and `unknown`, and only rewrite the status-bar DOM when pill HTML changes; playback clocks update without rebuilding status pills. Settings displays the loaded cache generation (`vN` from `app.js?v=N`) in `#settings-cache`.

Progress hides when `contracts.json` required checks pass. Shutdown confirmation is a centered modal. Cancel or backdrop tap does not start the script. When no script is running and Idle `required` and `warn` checks all pass, confirm does not invoke `script.theater_shutdown`. Status pills open device diagnostics and safe extras (picture mode, listening mode, Onkyo Setup, extra remote keys, Lumagen restart/reload). Activities own power and routing.

Activity button text uses `tile` when that field is set, and `label` otherwise. `label` is the helper option and the `contracts.json` key. The JVC sample tiles read Blu-Ray, Streaming, and Xbox.

Pills that share an `exclusive` key occupy one slot. The pill whose `activity` matches the selected activity id is shown; otherwise the pill in that slot with no `activity` is shown. In the JVC sample, Apple TV replaces Xbox while Watch Streaming is selected.

`name` is the on-screen room title. Each pill `label` is the device sheet title, and an optional pill `kicker` is the model line above it. `shutdownTitle` and `shutdownHint` are the shutdown confirmation. The JVC sample keeps Theater, NZ500, and the projector shutdown sentence. The living-room sample uses Living Room.

`roles.appletv` is optional. A rack without that role is valid: Apple TV settings stay hidden, and the shell does not require an Apple TV pill or a streaming activity. `/app-icon?id=` returns App Store artwork for a bundle id when an Apple TV apps grid is in use. The lookup host is limited to mzstatic, and the cache stays out of git.

## Cache Bust

After UI changes, increment the shared `?v=N` query on `styles.css`, `config.js`, `controls.js`, `ha_client.js`, `contracts.js`, `app_library.js`, `sheets_core.js`, `sheets/*.js`, `app.js`, and the `contracts.json` fetch together. Safari retains cached copies of these assets, and `serve.py` marks `?v=` assets immutable. Settings shows the active generation (`vN`) at the bottom of the sheet.

## iOS Constraints

iPhone has no `navigator.vibrate()`. Each tappable control receives a native `<input type="checkbox" switch>` overlay (`opacity: 0`, not `appearance: none`) so the finger tap is the haptic. Commands bind on that overlay via `TheaterControls.bindImmediate`. Scripted `.click()` on the switch is a no-op on iOS 26 and later.

Home Screen **Open as a Web App** uses `100vh` (not `100dvh`). On iOS those dynamic units are short by the status-bar inset. Xbox and disc pads then scale to the leftover stage height.

Play Xbox includes a native type field. Submit sends the string once as Xbox `remote.send_command` (a `text:` prefix when the value would otherwise be a reserved pad command). The field uses `type="password"` so the last character flashes, then hides. The console still has to focus a text box on the TV; the PWA does not open Xbox search.
