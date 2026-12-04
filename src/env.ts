import type { JobParams } from "./workflows/types";

/** Bindings, secrets and vars available to the Worker (see wrangler.toml). */
export interface Env {
  DB: D1Database;
  CLAUDE_WORKFLOW: Workflow<JobParams>;

  // Runtime secrets, set in the Cloudflare dashboard.
  DISCORD_TOKEN: string;
  DISCORD_PUBLIC_KEY: string;
  ANTHROPIC_API_KEY: string;

  // Plain configuration from wrangler.toml [vars].
  GUILD_ID: string;
  TEAM_ROLE_ID: string;
  DISCORD_APPLICATION_ID: string;
  TIMEZONE: string;
  CHECKIN_TIME: string;
  WEEKLY_DAY: string;
  WEEKLY_TIME: string;
  VOTE_HOURS: string;
  CURRENCY: string;
  EXPENSE_SPLIT: string;
  EXPENSE_CATEGORIES: string;
}
