# WIZ SNOOKER

WIZ SNOOKER is a separate game package integrated with the existing Express app and Socket.IO server. It uses the `/snooker` Socket.IO namespace, existing local Phaser dependency, existing WhatsApp bot sockets, MongoDB, and the shared WhatsApp identity helper. It does not create another web server or WhatsApp connection.

## WhatsApp commands

- `.game snooker` creates a public best-of-3 room.
- `.game snooker create private 5` creates a private best-of-5 room.
- `.game snooker join CODE` reserves the second player seat and sends a private one-use link.
- `.game snooker watch CODE` sends a read-only spectator link for a public room.
- `.game snooker status`, `.game snooker host`, `.game snooker leave`, `.game snooker leaderboard`, and `.game snooker help` are also available.
- `.game snooker stop` cancels the active lobby or match and closes its player links. Only the room host or a WhatsApp group admin can stop it.
- Existing `.game join CODE` and `.game jetfight ...` behavior remains routed to their existing games.

The web client is `/snooker.html`. Invitation tokens are hashed in MongoDB, expire after ten minutes, are one-use, and are exchanged for an HTTP-only same-site session cookie. Public room browsing exposes room codes, display names, avatars, current score, and turn only; it does not expose WhatsApp JIDs or invite tokens.

## Rules and controls

The server creates the 15 reds, 6 colours, and cue ball, simulates ball motion, cushion rebounds, ball collisions, friction, and pocketing, then validates the first contact, nominated colour, potted balls, fouls, penalties, score, turn, colour respots, the final colour sequence, and the tie-break black. Clients submit only an angle, power, spin, optional D placement, nominated colour, and an idempotency key. A room has two player seats. Up to 100 connected spectators can watch; spectator sessions are denied all player actions. Spectator chat is optional, text is limited to 140 characters, sends are rate-limited, and reactions use a fixed allowlist.

The client uses Phaser with a 2D shaded table, touch and mouse aiming, power controls, a spin control, cue-ball placement, keyboard aim/strike shortcuts, fullscreen and landscape requests with a portrait fallback, and synthesized audio that begins only after user interaction. Player avatars, match length, visibility, and spectator chat are configurable. No shot timer or solo practice mode is offered.

## Deployment

No dependency was added; `phaser` and `socket.io` were already installed. The deployment needs the existing `MONGODB_URI`, `JWT_SECRET` (at least 16 characters), and a public HTTPS origin through `PUBLIC_APP_URL` or `RENDER_EXTERNAL_URL`. The app continues to serve the existing `/socket.io` client and `/vendor/phaser` assets.

Room and match records persist in MongoDB, and Socket.IO reconnects re-read the current room state. The current deployment remains single-instance: live spectator capacity, room locks, and namespace delivery assume one Node process. Multi-instance operation needs a shared Socket.IO adapter and sticky routing before it can be claimed. Each room expires after six hours. The in-process physics simulation runs up to 12 seconds of simulated ball motion at 120 Hz per shot; the deployment should be load-tested before raising the 100-spectator limit.

## Verification scope

The `test/snooker-rules.test.js` suite exercises the implemented rule outcomes and role limits. `test/snooker-platform.test.js` verifies reuse of the existing Socket.IO server, namespace isolation, and same-origin/session checks. These are automated tests. They do not replace a connected MongoDB multiplayer session, WhatsApp delivery test, or real Android/iOS and desktop browser play test.
