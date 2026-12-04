import type { Deps } from "../deps";

export interface ScheduledRunContext {
  /** Local date (YYYY-MM-DD) this run belongs to. */
  runKey: string;
  /** True when started with /admin run. */
  manual: boolean;
  now: Date;
}

export type ScheduledJob = (deps: Deps, ctx: ScheduledRunContext) => Promise<void>;

/**
 * Scheduled jobs by name. The schedule itself is in schedule.ts:
 * "checkin" (daily at CHECKIN_TIME), "weekly" (WEEKLY_DAY at WEEKLY_TIME), "tick" (every 15 minutes).
 */
export const scheduledJobs: Record<string, ScheduledJob> = {};
