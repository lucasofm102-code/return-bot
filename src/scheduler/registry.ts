import { instanceId, type Deps } from "../deps";
import { sendDueTomorrowReminders } from "../reminders";
import { isoWeekKey } from "../time";
import { closeDuePolls } from "../weekly/vote";

export interface ScheduledRunContext {
  /** Local date (YYYY-MM-DD) this run belongs to. */
  runKey: string;
  /** True when started with /admin run. */
  manual: boolean;
  now: Date;
}

export type ScheduledJob = (deps: Deps, ctx: ScheduledRunContext) => Promise<void>;

/** Daily at CHECKIN_TIME: the morning post (a Claude Workflow) and due-tomorrow reminder DMs. */
async function checkinJob(deps: Deps, ctx: ScheduledRunContext): Promise<void> {
  // A manual run gets its own Workflow instance; the scheduled one runs once per day.
  const id = ctx.manual ? instanceId("morning", ctx.runKey, "manual", ctx.now.getTime()) : instanceId("morning", ctx.runKey);
  await deps.jobs.start(id, { type: "morning_post", date: ctx.runKey });
  await sendDueTomorrowReminders(deps, ctx.runKey);
}

/** WEEKLY_DAY at WEEKLY_TIME: the weekly report and priority vote (a Claude Workflow). */
async function weeklyJob(deps: Deps, ctx: ScheduledRunContext): Promise<void> {
  const week = isoWeekKey(ctx.runKey);
  const reportKey = ctx.manual ? `${week}-manual-${ctx.now.getTime()}` : week;
  await deps.jobs.start(instanceId("weekly", reportKey), { type: "weekly_report", date: ctx.runKey, reportKey });
}

/** Every 15 minutes: close priority votes whose time is up. */
async function tickJob(deps: Deps): Promise<void> {
  await closeDuePolls(deps);
}

/**
 * Scheduled jobs by name. The schedule itself is in schedule.ts:
 * "checkin" (daily at CHECKIN_TIME), "weekly" (WEEKLY_DAY at WEEKLY_TIME), "tick" (every 15 minutes).
 */
export const scheduledJobs: Record<string, ScheduledJob> = {
  checkin: checkinJob,
  weekly: weeklyJob,
  tick: tickJob,
};

/** Jobs /admin run can start. */
export const MANUAL_JOBS = ["checkin", "weekly", "tick"] as const;
