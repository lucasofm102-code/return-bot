# Return Agency bot

A private Discord bot that acts as Return Agency's project manager: tasks, a daily check-in,
a weekly report with a priority vote, expenses, decisions and call notes.

It runs on Cloudflare Workers (no server to look after), keeps its data in a Cloudflare D1
database, and uses Claude to read check-ins and call notes.

> **Setup guide coming soon.** A full step-by-step guide for setting this up without any
> coding is being added in a later pull request.

## For developers

- Rules for working in this repo: [CLAUDE.md](CLAUDE.md)
- `npm ci`, then `npm run typecheck` and `npm test`
- Workers Builds build command: `npm run build`
- Workers Builds deploy command: `npx wrangler deploy`
