/**
 * Turns the plain-text settings from wrangler.toml into checked, typed values.
 * This file has no Worker-only imports so the command registration script can use it too.
 */

export interface ConfigVars {
  GUILD_ID?: string;
  TEAM_ROLE_ID?: string;
  DISCORD_APPLICATION_ID?: string;
  TIMEZONE?: string;
  CHECKIN_TIME?: string;
  WEEKLY_DAY?: string;
  WEEKLY_TIME?: string;
  VOTE_HOURS?: string;
  CURRENCY?: string;
  EXPENSE_CATEGORIES?: string;
}

export interface Config {
  guildId: string;
  teamRoleId: string;
  applicationId: string;
  timezone: string;
  /** "HH:MM", 24-hour clock, in `timezone`. */
  checkinTime: string;
  /** 0 = Sunday ... 6 = Saturday. */
  weeklyDay: number;
  weeklyTime: string;
  voteHours: number;
  currency: string;
  expenseCategories: string[];
}

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Bot configuration problem: ${problems.join("; ")}`);
    this.name = "ConfigError";
  }
}

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

const SNOWFLAKE = /^\d{17,20}$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function parseCategories(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const name = part.trim();
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      out.push(name);
    }
  }
  return out;
}

/**
 * Parses and checks the configuration. Throws ConfigError listing every problem at once,
 * so the owner can fix them all in one go.
 */
export function loadConfig(vars: ConfigVars): Config {
  const problems: string[] = [];
  const str = (v: string | undefined) => (v ?? "").trim();

  const guildId = str(vars.GUILD_ID);
  if (!SNOWFLAKE.test(guildId)) problems.push("GUILD_ID must be your Discord server ID (a long number)");
  const teamRoleId = str(vars.TEAM_ROLE_ID);
  if (!SNOWFLAKE.test(teamRoleId)) problems.push("TEAM_ROLE_ID must be the Team role ID (a long number)");
  const applicationId = str(vars.DISCORD_APPLICATION_ID);
  if (!SNOWFLAKE.test(applicationId)) problems.push("DISCORD_APPLICATION_ID must be the application ID (a long number)");

  const timezone = str(vars.TIMEZONE) || "UTC";
  if (!isValidTimezone(timezone)) problems.push(`TIMEZONE "${timezone}" is not a valid time zone name (example: Europe/Lisbon)`);

  const checkinTime = str(vars.CHECKIN_TIME) || "10:00";
  if (!TIME.test(checkinTime)) problems.push(`CHECKIN_TIME "${checkinTime}" must look like 10:00`);
  const weeklyTime = str(vars.WEEKLY_TIME) || "10:00";
  if (!TIME.test(weeklyTime)) problems.push(`WEEKLY_TIME "${weeklyTime}" must look like 10:00`);

  const dayName = str(vars.WEEKLY_DAY) || "Monday";
  const weeklyDay = WEEKDAYS.findIndex((d) => d.toLowerCase() === dayName.toLowerCase());
  if (weeklyDay < 0) problems.push(`WEEKLY_DAY "${dayName}" must be a day name such as Monday`);

  const voteHours = Number(str(vars.VOTE_HOURS) || "24");
  if (!Number.isFinite(voteHours) || voteHours <= 0 || voteHours > 24 * 7) {
    problems.push("VOTE_HOURS must be a number of hours between 1 and 168");
  }

  const currency = (str(vars.CURRENCY) || "EUR").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) problems.push(`CURRENCY "${currency}" must be a three-letter code such as EUR`);

  const expenseCategories = parseCategories(str(vars.EXPENSE_CATEGORIES) || "Other");
  if (expenseCategories.length === 0 || expenseCategories.length > 25) {
    problems.push("EXPENSE_CATEGORIES must list between 1 and 25 names separated by commas");
  }

  if (problems.length > 0) throw new ConfigError(problems);
  return {
    guildId,
    teamRoleId,
    applicationId,
    timezone,
    checkinTime,
    weeklyDay,
    weeklyTime,
    voteHours,
    currency,
    expenseCategories,
  };
}
