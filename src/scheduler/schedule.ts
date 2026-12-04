/**
 * Works out which scheduled jobs are due, in the bot's time zone. The cron trigger fires
 * every 15 minutes (in UTC); a daily or weekly job is due from its local start time until
 * CATCH_UP_MINUTES later, and the job_runs table makes sure it runs only once per run key.
 */
import type { Config } from "../config";
import { addDays, minutesOfDay, weekdayOf, zonedParts } from "../time";

export const CATCH_UP_MINUTES = 60;

export type Schedule =
  | { job: string; kind: "daily"; time: string }
  | { job: string; kind: "weekly"; weekday: number; time: string }
  | { job: string; kind: "every_tick" };

export interface DueJob {
  job: string;
  /** Local date the run belongs to (YYYY-MM-DD), or null for every-tick jobs. */
  runKey: string | null;
}

/** The bot's fixed schedule, from wrangler.toml. */
export function buildSchedules(config: Config): Schedule[] {
  return [
    { job: "checkin", kind: "daily", time: config.checkinTime },
    { job: "weekly", kind: "weekly", weekday: config.weeklyDay, time: config.weeklyTime },
    { job: "tick", kind: "every_tick" },
  ];
}

export function dueJobs(now: Date, timezone: string, schedules: Schedule[]): DueJob[] {
  const local = zonedParts(now, timezone);
  const nowMinutes = local.hour * 60 + local.minute;
  const due: DueJob[] = [];
  for (const s of schedules) {
    if (s.kind === "every_tick") {
      due.push({ job: s.job, runKey: null });
      continue;
    }
    const start = minutesOfDay(s.time);
    // Today's run, or yesterday's if its catch-up window runs past midnight.
    for (const dayOffset of [0, -1]) {
      const date = addDays(local.date, dayOffset);
      const elapsed = nowMinutes - start - dayOffset * 24 * 60;
      if (elapsed < 0 || elapsed >= CATCH_UP_MINUTES) continue;
      if (s.kind === "weekly" && weekdayOf(date) !== s.weekday) continue;
      due.push({ job: s.job, runKey: date });
      break;
    }
  }
  return due;
}
