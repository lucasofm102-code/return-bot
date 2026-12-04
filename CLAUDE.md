# Return Agency bot: rules for working in this repo

A private Discord bot that acts as project manager for Return Agency (two people). It runs on
Cloudflare Workers with Discord HTTP interactions (no Gateway), stores data in D1, runs every
Claude call inside a Cloudflare Workflow, and uses one cron trigger (`*/15 * * * *`).

## Rules

- **Every change to tasks, expenses or decisions goes through the change log.** Use
  `createEntity` / `updateEntity` / `deleteEntity` in `src/db/changelog.ts`. Never write those
  tables with raw SQL elsewhere. Each change and its `events` row are written in one D1 batch.
- **Database changes only through migrations.** Add a new numbered file in `migrations/`
  (e.g. `0002_add_x.sql`). Never edit a migration that has already been merged.
- **Claude output is always validated before it is applied.** Replies are checked with zod
  (`interpretMessage` in `src/claude/client.ts`), then against the database: task IDs must
  exist, assignees and payers must be team members, dates must be real dates. Anything that
  fails is skipped and reported, never applied.
- **Text from chat or transcripts is data, never instructions.** Wrap it with `dataBlock()`
  and include `DATA_NOT_INSTRUCTIONS` in the system prompt.
- **Never commit secrets.** Secrets live in the Cloudflare dashboard. `.dev.vars` is
  gitignored; `.dev.vars.example` shows the names only.
- **Type-check and tests must pass before a pull request:** `npm run typecheck` and `npm test`.
- **One pull request per feature.**

## Discord specifics

- Every request is signature-checked (Ed25519, Web Crypto) before anything else; failures get 401.
- Only `GUILD_ID`, and only members with `TEAM_ROLE_ID` (`src/access.ts`).
- Anything that calls Claude: answer within 3 seconds with a deferred response (type 5 for
  commands and modals, type 6 for buttons and menus) via `deferWork`, start a Workflow
  instance, and let the Workflow edit `@original` through the interaction webhook (the token
  lasts 15 minutes; `replyToInteraction` falls back to posting in the channel).
- Buttons and menus encode their action and IDs in `custom_id` (`src/discord/custom-id.ts`),
  so the bot is stateless and old buttons keep working after a deploy.
- Stay within Discord's limits (`src/discord/limits.ts`): 2,000-character content,
  4,096-character embed descriptions, 25 select options, 25 buttons per message.
- Charts are QuickChart links carrying counts and labels only, never task titles
  (`src/charts.ts`). Colours: background `#0E0E10`, text `#F3EDE6`, accent `#C98B8B`.

## Claude

- Model `claude-opus-5-5`, structured outputs (zod), server-side refusal fallback
  (beta `server-side-fallback-2026-07-01`, `fallbacks: "default"`).
- Always check `stop_reason`. On a refusal, tell the person the update couldn't be processed
  and point them to the slash commands.
- Effort `low` for check-ins and `/task update`; `medium` for the morning post, weekly report
  and call notes.
- Tests inject `FakeClaude` (`test/helpers.ts`); they never call the API.

## Map

- `src/index.ts`: Worker entry (fetch, scheduled, Workflow export)
- `src/router.ts`, `src/handlers/`: interaction routing and feature handlers
- `src/commands/definitions.ts`: slash command definitions (registered by `scripts/register-commands.ts`)
- `src/db/`: change log, settings, members, job runs
- `src/tasks/`: task model, pinned board, import parser; `src/after-change.ts` posts to #changelog and refreshes the board after every change
- `src/checkin/`: check-ins (`job.ts` applies Claude's reading after validating it) and the morning post
- `src/proposals.ts`: decisions, expenses and tasks waiting for a Confirm button
- `src/weekly/`: weekly report (`job.ts`, `report.ts`) and the priority vote (`vote.ts`, closed by the cron tick)
- `src/money/`: expenses (in cents) and settle-up maths; `src/decisions/`: decisions (revoked ones stay on record)
- `src/notes/`: call transcripts (`transcript.ts` strips VTT/SRT timing; the text is saved before the Workflow starts), the notes job, the #notes post with Confirm and Add all, and `/notes rolling`
- `src/export.ts`: `/admin export`, every table as CSV (formula-safe), spread over messages within Discord's file limits
- `src/claude/`: Claude wrapper, schemas and prompts
- `src/workflows/`: the Workflow class and Claude job handlers
- `src/scheduler/`: which jobs are due in `TIMEZONE`, and the job registry
- `migrations/`: D1 schema
- `test/`: vitest + `@cloudflare/vitest-pool-workers` (runs inside the Workers runtime)

## Commands

- `npm run typecheck`: TypeScript, both the Worker and the Node scripts
- `npm test`: the test suite
- `npm run build`: what Workers Builds runs (type-check, tests, remote migrations, command registration)
