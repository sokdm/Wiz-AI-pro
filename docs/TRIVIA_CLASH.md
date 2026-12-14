# Trivia Clash

Trivia Clash is a persistent, WhatsApp-verified multiplayer quiz for a group. The browser provides the host and player dashboards; the bot remains the identity and invitation authority.

## WhatsApp commands

- `.game help` — show commands.
- `.game trivia` — create a room in the current group. The creator receives a private host link; the group receives the room code and player instructions.
- `.game join CODE` — request a private, single-use player link for a waiting room in the current group.
- `.game host` — send the current host a fresh host link.
- `.game status` — report the active room and status.
- `.game leaderboard` — show the group’s cumulative standings from completed games.
- `.game transfer @player` — transfer a waiting room to a joined player. The current host or a WhatsApp group admin can do this.

Players open the private link and mark themselves ready. The host can set the question category, difficulty, question count, and timer. At least two players must be ready before starting. The host can remove a player; removal is stored and blocks new links and existing sessions.

## Questions, scoring, and reliability

Questions are retrieved on game start from the Open Trivia Database (OpenTDB). The provider gets one bounded retry for transient network failures or rate limiting. No questions are fabricated or sent if the provider is unavailable, rate-limited, or returns too few results. OpenTDB does not require an API key. The server stores questions and answers in MongoDB, keeps correct answers and current-round scores out of player payloads until each round closes, accepts one answer per player per question, and calculates scores on the server.

Room state, participants, invitations, answers, and results use the `TriviaRoom`, `TriviaPlayer`, `TriviaInvitation`, `TriviaAnswer`, and `TriviaResult` MongoDB collections. Active timers are restored after a process restart, and an interrupted question-fetch operation returns to the waiting state. Socket.IO updates connected dashboards, and a reconnect reloads the authoritative room state. Correct answers and score changes from the current question remain hidden from players until that question closes.

## Environment and deployment

Required existing settings:

- `MONGODB_URI` — persistent MongoDB connection.
- `JWT_SECRET` — stable signing secret, at least 16 characters.

Public URL:

- `PUBLIC_APP_URL=https://your-render-service.onrender.com` is recommended.
- Render’s `RENDER_EXTERNAL_URL` is used if `PUBLIC_APP_URL` is unset.
- For local development, links default to `http://localhost:8090`.

The app serves `/trivia.html` and the Socket.IO endpoint from the same origin. Deploy the application with WebSocket support and MongoDB. Room timers and WhatsApp sockets are process-local, so run one application instance for this version; MongoDB persists the game state but does not yet provide cross-instance Socket.IO fanout or distributed timer locks.

## Invitation and privacy model

The bot verifies a WhatsApp group participant before issuing a private invitation. Invitation tokens are random, stored only as hashes, expire after 10 minutes, and can be consumed once. The browser exchanges a token for an HttpOnly, SameSite session cookie. Individual participant JIDs are neither sent to the browser nor stored; the original group JID is stored server-side so announcements stay bound to the correct group. Stable per-player HMAC hashes are derived using `JWT_SECRET`. Do not change that secret if preserving existing player identity is important. Players should not forward private invitation links.

The room code and group link alone do not authenticate a player. A participant must run `.game join CODE` in the original group to receive a private invitation.

## Verification

Run `npm test` and `npm run check`. Live WhatsApp delivery, MongoDB persistence, and Render WebSocket behavior require a configured deployment and a real connected WhatsApp session; they cannot be verified by offline unit tests alone.
