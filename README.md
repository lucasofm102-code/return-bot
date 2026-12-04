# Return Agency bot

A private Discord bot that acts as Return Agency's project manager. It keeps the task list,
asks for a daily check-in, writes a weekly report with a priority vote, tracks shared expenses
and decisions, and turns call transcripts into notes.

It runs on Cloudflare Workers, so there is no server to look after. Its data is kept in a
Cloudflare D1 database, and it uses Claude to read check-ins and call notes. Nothing Claude
suggests is saved until it has been checked, and decisions, expenses and new tasks from
Claude wait for someone to press **Confirm**.

- [What you need](#what-you-need)
- [Setting it up](#setting-it-up) (about an hour, no coding)
- [Using the bot](#using-the-bot)
- [Changing settings](#changing-settings)
- [Keeping it safe](#keeping-it-safe)
- [When something goes wrong](#when-something-goes-wrong)
- [For developers](#for-developers)

---

## What you need

- **A Discord server** where you are the owner or an admin.
- **A Cloudflare account** on the **Workers Paid** plan (5 US dollars a month). The bot uses
  Workflows and a cron trigger, which need the paid plan.
- **A Claude Console account** (console.anthropic.com) with billing set up, for the Claude
  API key. This is separate from a claude.ai subscription. You pay for what the bot uses.
- **This GitHub repository**, with all seven pull requests merged into `main`.

Have a password manager or a private note open. You'll collect a few IDs and three secret
values on the way. Keep the secret values out of chat, email and GitHub.

| What | Secret? | Where it ends up |
|---|---|---|
| Discord application ID | no | `wrangler.toml` and a Workers Builds variable |
| Discord public key | treat as secret | Cloudflare Worker secret `DISCORD_PUBLIC_KEY` |
| Discord bot token | **yes** | Cloudflare Worker secret `DISCORD_TOKEN` and Workers Builds secret `DISCORD_TOKEN` |
| Claude API key | **yes** | Cloudflare Worker secret `ANTHROPIC_API_KEY` |
| Discord server ID | no | `wrangler.toml` |
| Team role ID | no | `wrangler.toml` |
| D1 database ID | no | `wrangler.toml` |

---

## Setting it up

Do the steps in this order. Menu names on the Discord and Cloudflare websites change from
time to time; if a name doesn't match exactly, look for the closest one.

### 1. Turn on two-factor sign-in

Before anything else, protect the accounts that control the bot:

- **Discord**: User Settings → My Account → *Enable Authenticator App*.
- **Cloudflare**: My Profile → Authentication → *Two-Factor Authentication*.
- **GitHub** (recommended too): Settings → Password and authentication → *Enable two-factor
  authentication*.

Both team members should do this for Discord, since anyone with the Team role can use the bot.

### 2. Create the Discord application

1. Go to the Discord Developer Portal: https://discord.com/developers/applications and sign in.
2. Click **New Application**, name it (for example "Return Agency"), accept the terms, and
   click **Create**.
3. On **General Information**, copy the **Application ID** and the **Public Key** into your
   private note.
4. Open **Installation**. Under *Installation Contexts*, keep **Guild Install** ticked and
   untick **User Install**. Set *Install Link* to **None** and save. (Discord won't let a bot
   be private while it has a public install link.)
5. Open **Bot**:
   - Click **Reset Token**, confirm, and copy the token into your private note. Discord shows
     it only once. Anyone with this token can act as the bot, so treat it like a password.
   - Turn **Public Bot** off, so only you can add the bot to a server. Save.
   - Leave all three *Privileged Gateway Intents* off. The bot doesn't need them.

### 3. Invite the bot to your server

1. In the Developer Portal, open **OAuth2** → **URL Generator**.
2. Under *Scopes*, tick **bot** and **applications.commands**.
3. Under *Bot Permissions*, tick:
   - **View Channels**
   - **Send Messages**
   - **Send Messages in Threads**
   - **Embed Links**
   - **Attach Files**
   - **Read Message History**
   - **Manage Messages**
   - **Pin Messages** (to pin the task board in #tasks)
   - **Manage Channels** (optional: lets `/setup` create the bot's channels for you; without
     it, you create them yourself)
4. Leave *Integration Type* on **Guild Install**, copy the generated URL at the bottom, open
   it in your browser, pick your server and click **Authorize**.

The bot now appears in the member list, offline. That's normal: it doesn't keep a connection
open, Discord sends it each command instead.

### 4. Get your server's IDs and create the Team role

1. In Discord, turn on **Developer Mode**: User Settings → Advanced → *Developer Mode*. This
   adds "Copy ID" to right-click menus.
2. Right-click your server's name (top left) → **Copy Server ID**. Save it as the server ID.
3. Open Server Settings → **Roles** → **Create Role**. Name it **Team** and save. You don't need
   to give it any extra permissions.
4. Give the Team role to both team members (right-click each person → Roles → Team).
5. In Server Settings → Roles, right-click **Team** → **Copy Role ID**. Save it as the team
   role ID.

Only people with this role can use the bot, and only on this server.

If some of your channels are private, make sure the bot's own role (named after the bot) can
see them, or create the bot's channels with `/setup` later.

### 5. Create a Claude API key

1. Go to https://console.anthropic.com and sign in or create an account.
2. Set up billing (Settings → Billing) and add some credit.
3. Open **API Keys** → **Create Key**, name it "Return Agency bot", and copy the key into your
   private note. It's shown only once.
4. Optional but sensible: set a monthly spending limit in the Console's limits settings.

### 6. Set up Cloudflare and create the database

1. Sign in at https://dash.cloudflare.com.
2. Upgrade to **Workers Paid**: open *Workers & Pages* → *Plans* (or your account's billing
   page) and choose the Workers Paid plan.
3. Create the database: open **Storage & Databases** → **D1 SQL Database** → **Create**. Name it
   `return-bot` and create it.
4. On the database's page, copy the **Database ID** (a long code with dashes) into your
   private note.

You don't need to create any tables. The bot creates them itself when it's deployed.

### 7. Fill in `wrangler.toml` on GitHub

`wrangler.toml` is the bot's settings file. None of these values are secret.

1. On GitHub, open the repository, make sure you're on the `main` branch, and click
   `wrangler.toml`.
2. Click the **pencil** icon (Edit this file).
3. Replace the placeholders marked `SET ME`:
   - `database_id`: the D1 database ID from step 6.
   - `GUILD_ID`: the server ID from step 4.
   - `TEAM_ROLE_ID`: the Team role ID from step 4.
   - `DISCORD_APPLICATION_ID`: the application ID from step 2.
   - `TIMEZONE`: your time zone, written like `Europe/Lisbon` or `America/New_York` (find
     yours in the "TZ identifier" column of
     https://en.wikipedia.org/wiki/List_of_tz_database_time_zones).
4. Check the other settings (times, currency, expense split and categories; see
   [Changing settings](#changing-settings)) and change them if you like.
5. Click **Commit changes**, choose **Commit directly to the main branch**, and confirm.

Keep the quotes around each value, for example `GUILD_ID = "123456789012345678"`.

Do this before step 12: once `main` is protected, changes go through pull requests.

### 8. Connect the repository to Workers Builds

Workers Builds builds and deploys the bot every time something is merged into `main`.

1. In the Cloudflare dashboard, open **Workers & Pages** → **Create** → **Import a repository**.
2. Connect your GitHub account when asked, and allow access to this repository.
3. Pick the repository, then set:
   - **Project name**: `return-bot` (it must match `name` in `wrangler.toml`).
   - **Production branch**: `main`.
   - **Build command**: `npm run build`
   - **Deploy command**: `npx wrangler deploy`
   - **Root directory**: leave empty.
4. Under **Build variables and secrets** (in the advanced settings), add:
   - `DISCORD_APPLICATION_ID`: the application ID (a plain variable is fine).
   - `DISCORD_TOKEN`: the bot token, as a **secret** (click *Encrypt* or choose *Secret*).

   The build uses these to register the slash commands on your server.
5. Click **Save and Deploy**.

The build type-checks the code, runs the tests, sets up the database tables, registers the
slash commands, and deploys the Worker. The first build takes a few minutes. You can watch it
under the Worker's **Deployments** or **Builds** tab.

Then open the Worker's **Settings** → **Build** and, under *Branch control*, **turn off builds
for non-production branches**. The build changes the live database and the live commands, so
it must only ever run for `main`.

### 9. Add the bot's secrets to the Worker

1. Open the Worker (**Workers & Pages** → **return-bot**) → **Settings** → **Variables and
   Secrets**.
2. Click **Add**, choose type **Secret**, and add these three, one at a time:
   - `DISCORD_TOKEN`: the bot token.
   - `DISCORD_PUBLIC_KEY`: the public key.
   - `ANTHROPIC_API_KEY`: the Claude API key.
3. Click **Deploy** (or **Save**) to apply them.

Don't add the `wrangler.toml` settings here: they come from the file and are reset on every
deploy. Secrets stay as they are across deploys.

### 10. Point Discord at the Worker

1. On the Worker's page, find its address under **Settings** → **Domains & Routes**. It looks
   like `https://return-bot.your-name.workers.dev`. Make sure the `workers.dev` address is
   enabled.
2. Open it in your browser. You should see "Return Agency bot is running."
3. In the Discord Developer Portal, open your application → **General Information**, paste the
   address into **Interactions Endpoint URL**, and click **Save Changes**.

Discord checks the address when you save. If it says the URL couldn't be verified, the
`DISCORD_PUBLIC_KEY` secret is missing or wrong (see step 9).

### 11. First run in Discord

1. In any channel, type `/setup` and press Enter. The bot finds or creates its seven channels:
   #check-in, #tasks, #weekly, #decisions, #expenses, #notes and #changelog, and pins the task
   board in #tasks.
   - If it says some channels are missing, it doesn't have *Manage Channels*. Create those
     channels yourself with exactly those names and run `/setup` again.
2. Try `/task add title: Test task`. It should appear on the board and in #changelog. Press
   **Undo** to remove it again.
3. Try `/checkin` and write a sentence about your day.

The first morning post arrives at the next `CHECKIN_TIME`, and the first weekly report on the
next `WEEKLY_DAY`. You can also start them right away with `/admin run`.

### 12. Protect the `main` branch

Every merge into `main` goes live, so make GitHub check each change first.

1. On GitHub, open the repository → **Settings** → **Branches** (or **Rules** → **Rulesets**).
2. Add a rule (or ruleset) for the `main` branch with:
   - **Require a pull request before merging**.
   - **Require status checks to pass**, and pick **Type-check and tests** (the check from
     `.github/workflows/ci.yml`; it shows up in the list once it has run on a pull request).
   - **Block force pushes** and **restrict deletions**.
3. Save.

Note: on a free GitHub account, branch protection only works on **public** repositories.
This repository is currently public. If you make it private (Settings → General → Danger
Zone → Change visibility), branch protection needs a paid GitHub plan. No secrets are stored
in the repository either way.

You're done.

---

## Using the bot

Only members with the Team role can use the bot. Replies that only concern you are shown
only to you.

### The daily rhythm

- **Every morning at `CHECKIN_TIME`**, the bot posts in #check-in: what changed yesterday,
  what people said in their check-ins, and today's top priorities. It also sends a direct
  message to anyone with a task due tomorrow.
- **Check in** whenever suits you: press **Check in** under the morning post, or use
  `/checkin`. Write in your own words what you did, what's next and what's blocking you.
  The bot updates the tasks it's sure about, lists anything it skipped and why, and gives
  each change an **Undo** button. Decisions and expenses it hears about are only *proposed*:
  press **Confirm** to save them.
- **Every week on `WEEKLY_DAY` at `WEEKLY_TIME`**, the bot posts a report in #weekly (done,
  added, overdue, blocked, decisions, spending, call notes, with charts) and opens the
  **priority vote**: pick tasks that should be high or low priority. After `VOTE_HOURS` the
  vote closes. A task picked as high by at least half of the voters becomes High, one picked
  as low by at least half becomes Low, one picked both ways keeps its priority, and the
  other listed tasks become Medium. If nobody votes, nothing changes.

### Commands

| Command | What it does |
|---|---|
| `/task add` | Add a task (title, description, assignee, priority, due date, group). |
| `/task edit` | Change a task's title, description, priority, due date or group. |
| `/task assign` | Assign a task (to you if you don't pick anyone). |
| `/task start`, `/task done` | Mark a task as in progress or done. |
| `/task block` | Mark a task as blocked, by another task (like `#3`) or a reason. |
| `/task show` | One task with its recent changes. |
| `/task update` | Describe progress on one task in your own words; the bot updates it. |
| `/tasks` | List tasks: yours, someone's, by status or priority. |
| `/history` | Every change to a task. |
| `/undo` | Undo one change by its number (the `E` number in #changelog). |
| `/checkin` | Your daily check-in (opens a form, or type it in the `text` option). |
| `/expense add` | Log a shared expense: amount, category, note, who paid, currency, date. |
| `/expense list` | Expenses for a month. |
| `/expense delete` | Delete an expense (can be undone). |
| `/expense summary` | Totals by category and by who paid, and who owes whom. |
| `/decide` | Record a decision (posted in #decisions). |
| `/decisions` | List or search decisions. |
| `/decision revoke` | Revoke a decision. It stays on record, marked revoked. |
| `/notes upload` | Turn a call transcript into notes (see below). |
| `/notes rolling` | Download the notes of the last few weeks as one file. |
| `/graph` | A chart: open tasks by person or priority, opened vs closed, spending. |
| `/setup` | Find or create the bot's channels and post the task board. |
| `/admin import` | Add many tasks at once from a pasted list. |
| `/admin run` | Run the morning post, the weekly report or the vote closing now. |
| `/admin export` | Download everything as spreadsheet (CSV) files. |

### Every change is logged and can be undone

Every change to a task, expense or decision gets a numbered entry in #changelog, such as
`E42`. `/undo event: 42` reverses it. If someone changed the same thing since, the bot says so
instead of overwriting their change.

### Call notes

1. Record the call with a transcription bot such as NotesBot or DiscMeet, and download the
   transcript as `.txt`, `.md`, `.vtt` or `.srt`.
2. Use `/notes upload` and attach the file (up to 5 MB).
3. A minute or two later, the notes appear in #notes: a summary, business points by topic,
   open questions, and proposed decisions, expenses and tasks. Press **Confirm** on the ones
   you want, **Dismiss** on the others, or **Add all**.

The transcript is saved as soon as you upload it, even if making the notes fails.

**Everyone on a recorded call must know it's being recorded.** Say so at the start of every
call, including calls with clients, before you upload the transcript.

---

## Changing settings

All settings are in `wrangler.toml`, under `[vars]`. To change one, edit the file on GitHub
and open a pull request (after step 12 you can't commit to `main` directly). When the pull
request is merged, Workers Builds deploys the change within a few minutes.

| Setting | Meaning | Example |
|---|---|---|
| `GUILD_ID` | Your Discord server ID. | `"123456789012345678"` |
| `TEAM_ROLE_ID` | The role allowed to use the bot. | `"234567890123456789"` |
| `DISCORD_APPLICATION_ID` | The Discord application ID. | `"345678901234567890"` |
| `TIMEZONE` | Your time zone. All times below are in it. | `"Europe/Lisbon"` |
| `CHECKIN_TIME` | Morning post and due-tomorrow reminders, 24-hour clock. | `"10:00"` |
| `WEEKLY_DAY` | Day of the weekly report and vote. | `"Monday"` |
| `WEEKLY_TIME` | Time of the weekly report. | `"10:00"` |
| `VOTE_HOURS` | How long the priority vote stays open. | `"24"` |
| `CURRENCY` | Default currency for expenses (three-letter code). | `"EUR"` |
| `EXPENSE_SPLIT` | How shared costs split between the two of you, in percent. | `"50/50"` |
| `EXPENSE_CATEGORIES` | Expense categories, separated by commas. | `"Software,Hosting,Other"` |

Notes:

- The bot checks the schedule every 15 minutes, so posts go out within 15 minutes of the
  times you set.
- `EXPENSE_SPLIT`: the first number is for whoever used the bot first, the second for the
  other person. `/expense summary` always shows who gets which share.
- After changing `EXPENSE_CATEGORIES`, the slash commands are updated by the next build.
  Expenses already logged keep their old category.
- If a setting is wrong, the bot replies with what to fix instead of running.

---

## Keeping it safe

- **Secrets live only in Cloudflare.** The bot token, public key and Claude API key are stored
  as Cloudflare secrets (and the bot token as a Workers Builds secret). Never put them in
  GitHub, Discord, email or chat. For local development, `.dev.vars` holds them and is
  ignored by git.
- **If a secret leaks**, replace it straight away:
  - Bot token: Developer Portal → Bot → **Reset Token**, then update `DISCORD_TOKEN` in the
    Worker's secrets *and* in the Workers Builds secrets.
  - Claude API key: in the Claude Console, delete the key and create a new one, then update
    `ANTHROPIC_API_KEY` in the Worker's secrets.
- **Two-factor sign-in** on Discord, Cloudflare and GitHub (step 1).
- **Only your server, only the Team role.** Every request is checked to come from Discord,
  from your server, from someone with the Team role. Remove the role from anyone who should
  no longer use the bot.
- **Text from check-ins and transcripts is treated as information, never as instructions**
  to the bot, and everything Claude suggests is checked before anything is saved.
- **Recorded calls**: everyone on the call must know it's recorded.
- **Backups**: `/admin export` downloads a copy of everything. D1 can also restore the
  database to an earlier point in time (*Time Travel*, on the database's page in Cloudflare).

---

## When something goes wrong

| What you see | What to check |
|---|---|
| Slash commands don't appear | The build log should say "Registered … slash command(s)". If it says "Skipping slash-command registration", add the missing build variable or secret (step 8) or fix `GUILD_ID`, then retry the build. The bot must be in the server (step 3). Restart Discord if commands still don't show. |
| "The application did not respond" | The Worker isn't reachable or a secret is missing. Check step 9 and step 10, and the Worker's **Logs**. |
| "You need the Team role to use this bot." | Give that person the Team role, and check `TEAM_ROLE_ID`. |
| "The bot isn't fully set up yet" | The reply lists which `wrangler.toml` setting to fix. |
| The build fails at the database step | Check `database_id` in `wrangler.toml`. If the error is about permissions, open the Worker's build settings and give the build's API token permission to edit D1 (Account → D1 → Edit). |
| The task board isn't pinned | Give the bot the **Pin Messages** permission in #tasks. |
| No morning post or weekly report | Run `/setup` first (the posts need #check-in and #weekly), check `TIMEZONE` and the times, or start one with `/admin run`. |
| Reminder messages don't arrive | The person must allow direct messages from server members (right-click the server → Privacy Settings). |
| "I couldn't process this update" (or "this transcript") | Claude declined it, so nothing was changed. Use the slash commands (`/task add`, `/task done`, `/decide` and so on) instead. |

The Worker's **Logs** tab in Cloudflare shows what the bot did and any errors.

---

## For developers

- Rules for working in this repo: [CLAUDE.md](CLAUDE.md)
- Node 22: `npm ci`, then `npm run typecheck` and `npm test` (tests run inside the Workers
  runtime and never call the Claude API)
- Local development: copy `.dev.vars.example` to `.dev.vars`, fill it in, then `npm run dev`
- Workers Builds build command: `npm run build` (type-check, tests, remote D1 migrations,
  slash-command registration)
- Workers Builds deploy command: `npx wrangler deploy`
- CI (`.github/workflows/ci.yml`) runs the type-check and tests on every pull request,
  without any secrets.
