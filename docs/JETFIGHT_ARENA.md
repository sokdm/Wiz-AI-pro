# JETFIGHT ARENA — playable match

Jetfight Arena now supports a complete browser-based energy-tag match for 2–12 WhatsApp-verified players. It uses the existing WIZ AI PRO Express server, MongoDB, Baileys identity, and Socket.IO server. Trivia Clash remains separate.

## WhatsApp commands

- `.game jetfight` — create a room in the current group.
- `.game jetfight join ROOM_CODE` — reserve a seat and receive a private, one-use player link.
- `.game jetfight status` — check the active Jetfight room in the current group.
- `.game jetfight host` — resend the current host's private link.
- `.game jetfight help` — show instructions.

The existing `.game join CODE` command remains Trivia Clash's join command. The group receives the room code and lobby announcement; each player must use the private WhatsApp invitation to authenticate.

## Host settings and repeat matches

The host can set the room capacity (2–12), round duration (60–300 seconds), and score target (1–20 tags) while the lobby is open. Capacity cannot be reduced below seats already reserved. The Neon Hangar is currently the only arena. All joined pilots must be ready and at least two must be present before the host can start.

After results, the host can reopen the same room for another round. Removed or departed pilots remain excluded; active members stay in the room and must ready up again. Each start receives a fresh match ID so the old record is preserved.

## Match flow and controls

- Join the room from WhatsApp, select Nova, Bolt, Aero, or Pixel, and mark ready.
- The host can start once at least two joined players are ready. Earlier Stage 1 `match_ready` rooms can also be started.
- The match begins after a three-second countdown in the Neon Hangar. The first pilot to five tags wins; otherwise the match ends after two minutes.
- Default settings are two minutes and five tags; host changes are persisted for that room.
- Move with **A/D** or **←/→**; jump with **Space**; use the jetpack with **W/↑**; boost with **Shift**; tag with **J/Z**.
- Mobile players use the on-screen move, jump, fly, boost, and tag controls. Inputs are released when a pointer is cancelled, the page loses focus, or the document is hidden.
- Jetpack fuel drains while flying, regenerates over time and faster at marked stations. Boost and tag actions have cooldowns. Falling or being tagged triggers a protected respawn.
- The HUD shows score, standings, match time, fuel, boost/tag cooldowns, and connection state. Lite and Balanced settings adjust local visual effects.

## Gameplay and real-time architecture

- `services/jetfight-simulation.js` is the authoritative deterministic game simulation: movement, gravity, jump, fuel, boost, collisions, boundaries, safe spawn selection, energy tags, protection, scoring, and match results.
- `services/jetfight-game-runtime.js` runs each room at 30 simulation ticks per second and broadcasts snapshots at 12 per second. It accepts rate-limited boolean controls only; clients cannot submit positions, scores, player identities, or permissions.
- `public/jetfight-map.js` defines the Neon Hangar world, platforms, recharge stations, and spawn points, shared by server simulation and browser rendering.
- `public/jetfight-game.js` renders original animated vector pilots and the arena with Phaser. It implements keyboard/touch controls, HUD, camera follow, visual tag effects, settings, and results.
- `public/jetfight.html`, `public/jetfight.css`, and `public/jetfight.js` keep the lobby separate and switch to the game when the room enters countdown, playing, or completed state.
- The existing authenticated `/jetfight` Socket.IO namespace isolates game events from Trivia. The server verifies the HttpOnly room session and derives identity and host permissions from current database membership.
- Results and final per-player scores are stored on the Jetfight room. An interrupted countdown or match is finalized with the last persisted scores after a server restart.

Phaser is served locally from the installed package; the game does not depend on external game assets or a CDN. Character art is original vector-style rendering rather than a downloaded sprite pack.

## Profiles, progression, and records

Jetfight-specific profiles keep preferred characters, equipped cosmetics, and unlocked cosmetics separate from Trivia-specific player data. Match history is stored under a unique match ID and powers the player profile and current WhatsApp-group leaderboard. Stats are calculated from completed match records, avoiding duplicate increments on retry.

XP is awarded deterministically: 50 completion XP, 20 XP per tag, and 10 XP per placement position (`max(0, playerCount - place + 1)`). Levels advance every 100 lifetime XP. Achievements unlock at one completed match, 10 tags, and five wins. Standard cosmetics are available at the start; Nebula Trail unlocks at 250 XP, Prism Visor at 600 XP, and Solar Flare at 1,200 XP. Cosmetics and favorite characters are saved to the profile and reflected in the lobby and match.

## Data, configuration, and deployment

Jetfight uses dedicated `JetfightRoom`, `JetfightInvitation`, `JetfightMatch`, and `JetfightPlayerProfile` models. Verified identities reuse the existing `TriviaPlayer` profile and HMAC identity namespace; raw player WhatsApp JIDs are not stored. Room codes are unique, active rooms are unique per WhatsApp group, capacity is limited to 12, match records are idempotently keyed by match ID, and invitations are hashed, one-use, and time-limited.

Completion announcements are persisted as pending work and retried periodically when the existing bot transport becomes available. The runtime also repairs recent completed room records after a process restart.

No new environment variables are required. Existing settings remain:

- `MONGODB_URI` — persistent MongoDB connection.
- `JWT_SECRET` — stable signing secret of at least 16 characters.
- `PUBLIC_APP_URL` — recommended HTTPS public origin; Render's `RENDER_EXTERNAL_URL` is the fallback.
- `PORT` and `NODE_ENV` — existing server settings.

The live simulation, room timers, and Socket.IO fanout are process-local. Run one application instance; horizontal scaling requires shared Socket.IO adapters and distributed match coordination.

## Verification and limitations

Run `npm test` and `npm run check` for automated verification. Tests cover room/security rules, Socket.IO isolation, server-owned inputs, movement, fuel, collisions, boost, tagging, respawns, scoring, standings, and match timing.

Automated tests do not replace a live multi-device match. This workspace has not verified real MongoDB persistence, WhatsApp delivery, deployment hosting, or physical Android/iOS touch behavior. The game uses lightweight vector art and one arena; it does not include downloaded sprite assets, sound, multiple maps, or horizontal multi-instance simulation.
