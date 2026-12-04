import type { Deps } from "../deps";
import { sendDueTomorrowReminders } from "../reminders";

export interface ScheduledRunContext {
  /** Local date (YYYY-MM-DD) this run belongs to. */
  runKey: string;
  /** True when started with /admin run. */
  manual: boolean;
  now: Date;
}

export type ScheduledJob = (deps: Deps, ctx: ScheduledRunContext) => Promise<void>;

/** Daily at CHECKIN_TIME. */
async function checkinJob(deps: Deps, ctx: ScheduledRunContext): Promise<void> {
  await sendDueTomorrowReminders(deps, ctx.runKey);
}

/**
 * Scheduled jobs by name. The schedule itself is in schedule.ts:
 * "checkin" (daily at CHECKIN_TIME), "weekly" (WEEKLY_DAY at WEEKLY_TIME), "tick" (every 15 minutes).
 */
export const scheduledJobs: Record<string, ScheduledJob> = {
  checkin: checkinJob,
};

/** Jobs /admin run can start. */
export const MANUAL_JOBS = ["checkin", "weekly", "tick"] as const;
