/**
 * Runs on the cron trigger (every 15 minutes): finds the jobs due in TIMEZONE, claims each
 * run so it happens once, and starts it. `/admin run <job>` uses runJobNow.
 */
import type { Deps } from "../deps";
import { claimRun } from "../db/job-runs";
import { localDate } from "../time";
import { scheduledJobs } from "./registry";
import { buildSchedules, dueJobs } from "./schedule";

export async function runScheduled(deps: Deps, now: Date): Promise<string[]> {
  const ran: string[] = [];
  for (const { job, runKey } of dueJobs(now, deps.config.timezone, buildSchedules(deps.config))) {
    const runner = scheduledJobs[job];
    if (!runner) continue; // feature not installed yet
    if (runKey !== null && !(await claimRun(deps.db, job, runKey, now))) continue;
    try {
      await runner(deps, { runKey: runKey ?? localDate(now, deps.config.timezone), manual: false, now });
      ran.push(job);
    } catch (err) {
      console.error(`Scheduled job ${job} failed`, err);
    }
  }
  return ran;
}

export async function runJobNow(deps: Deps, job: string): Promise<boolean> {
  const runner = scheduledJobs[job];
  if (!runner) return false;
  const now = deps.now();
  await runner(deps, { runKey: localDate(now, deps.config.timezone), manual: true, now });
  return true;
}
