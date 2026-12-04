/**
 * Records that a scheduled job ran for a given day or week. The insert is the claim:
 * if two cron ticks race, only one of them gets to run the job.
 */
export async function claimRun(db: D1Database, job: string, runKey: string, now: Date): Promise<boolean> {
  const result = await db
    .prepare("INSERT OR IGNORE INTO job_runs (job, run_key, ran_at) VALUES (?, ?, ?)")
    .bind(job, runKey, now.toISOString())
    .run();
  return result.meta.changes === 1;
}
