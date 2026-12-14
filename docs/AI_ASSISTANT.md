# AI assistant and plugins

## Implemented assistant commands

- `.ai <question>`, `.gpt <question>`, `.ask <question>`, `.code <description>`, `.debug <code>`, `.explain <topic>`, `.rewrite <text>`, `.humanize <text>`, `.math <problem>`, and `.roleplay <personality>` use OpenRouter chat models. Model selection follows the existing OpenRouter task routing.
- `.factcheck <claim>` and `.research <topic>` use OpenRouter web search and ask for source URLs. Results depend on the provider returning current sources; they are not generated from a live-data fallback.
- `.pdf <instructions>` and `.readpdf` analyze a quoted PDF using locally extracted text and OpenRouter. Reply to a PDF document. Files are limited to 15 MB and analysis to the first 16,000 extracted characters. Scanned PDFs without extractable text are not supported.
- `.vision <question>`, `.analyze <question>`, and `.describe <question>` analyze a quoted image using an OpenRouter vision-capable model.
- `.memory on|off` controls whether new `.ask`-family chat turns are retained. Memory is off by default. Turning it off stops reading and saving history but does not erase existing records.
- `.mymemory` displays recent saved history in a private chat. `.clearchat` deletes the saved history for the current chat.
- `.setpersonality <description>` stores a custom assistant personality for the bot account.

Memory and personality controls are owner-only. Conversations are stored in MongoDB in the `AiConversation` collection, scoped by bot account and WhatsApp chat; group threads are additionally separated by the sender JID. Users can delete the current chat's stored history with `.clearchat`.

All model and web-search requests use the existing server-side `OPENROUTER_API_KEY` integration. PDF text extraction is local and uses `pdf-parse`; it does not introduce another provider or key.

Text, web, and PDF assistant requests—including `.ai` and `.gpt`—allow at most `OPENROUTER_DAILY_AI_REQUEST_LIMIT` requests per bot account per UTC day (default `30`). The counter and provider-reported cost are stored in the `AiUsage` collection. Failed provider attempts count toward the request cap. This is a request limit, not a fixed-dollar spend guarantee; existing standalone translation, vision/OCR, TTS, and automatic-reply routes do not yet use this per-account counter.

## Plugin interface

Trusted local CommonJS plugins are loaded from `plugins/*.js`. Each plugin exports an `id`, `name`, `permissions` array, optional `enabledByDefault` and `defaultConfig`, and a synchronous `register({ registerCommand, config, permissions })` function. Commands are registered through the scoped registrar, which rejects duplicate names and permissions not declared by that plugin. A failed plugin registration is rolled back without stopping other plugins.

The owner-only `.plugins` command lists, enables, and disables plugins. Enabled state is stored in `data/plugins.json`. Plugin code runs in the bot process and is trusted deployment code; this interface is not a JavaScript sandbox. Credentials belong in server environment variables, not plugin settings or command output. On deployments with an ephemeral filesystem, mount persistent storage for `data/` or plugin settings can reset during redeploys.

Use `.plugins config <id> <JSON object>` to update a plugin's non-secret settings. The plugin may validate its configuration and receives the stored configuration during registration.

The plugin layer currently covers the persistent AI assistant. Existing command modules remain in place and are not automatically treated as third-party plugins.

The existing `.filter` command stores word lists and kick-mode settings in `data/` files, surviving process restarts when that directory is retained. This is not yet a multi-instance or deployment-durable MongoDB group-settings system. Automatic removal messages are sent only when WhatsApp returns a successful participant-action status.

## Remaining expansion work

This is the first staged implementation, not completion of the full platform expansion. Durable reminders, persistent group moderation, transactional economy, queued media jobs, payment verification, and the dashboard control centers are not implemented by this stage and must not be advertised as complete.
