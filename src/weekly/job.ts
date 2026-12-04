/**
 * The weekly Workflow job, at WEEKLY_DAY WEEKLY_TIME:
 *   1. ask Claude for the report (effort medium); on a refusal or failure, use a plain version,
 *   2. post the report with the four charts in #weekly and store it in `reports`,
 *   3. open the priority vote.
 * Votes are closed by the cron tick (see vote.ts), not by this job.
 */
import type { Deps } from "../deps";
import { getChannelId } from "../db/settings";
import type { JobHandler } from "../workflows/runtime";
import { gatherWeekly } from "./data";
import { buildReportMessage, reportContent, weeklyRequest } from "./report";
import { openVote } from "./vote";

export interface WeeklyJobParams {
  /** The report day (YYYY-MM-DD, local). */
  date: string;
  /** Unique per run: the ISO week for scheduled runs, with a suffix for manual ones. */
  reportKey: string;
}

async function ensureReportRow(deps: Deps, key: string): Promise<{ id: number; status: string }> {
  await deps.db
    .prepare("INSERT OR IGNORE INTO reports (week_key, status, created_at) VALUES (?, 'pending', ?)")
    .bind(key, deps.now().toISOString())
    .run();
  return (await deps.db.prepare("SELECT id, status FROM reports WHERE week_key = ?").bind(key).first<{ id: number; status: string }>())!;
}

export const weeklyJob: JobHandler<{ type: "weekly_report" } & WeeklyJobParams> = {
  async run(params, { deps, step }) {
    const channelId = await getChannelId(deps.db, "weekly");
    if (!channelId) {
      console.warn("No #weekly channel yet (run /setup); skipping the weekly report");
      return;
    }
    const report = await step.do("create the report record", () => ensureReportRow(deps, params.reportKey));

    if (report.status !== "posted") {
      const answer = await step
        .do("ask Claude", async () => deps.claude.structured(weeklyRequest(await gatherWeekly(deps, params.date))))
        .catch((err) => {
          console.error("Weekly report: Claude failed after retries; posting the plain version", err);
          return null;
        });

      await step.do("post the report", async () => {
        const data = await gatherWeekly(deps, params.date);
        const content = reportContent(data, answer);
        const message = await deps.discord.sendMessage(channelId, await buildReportMessage(deps, data, content));
        await deps.db
          .prepare("UPDATE reports SET status = 'posted', content_json = ?, posted_at = ? WHERE id = ?")
          .bind(JSON.stringify({ ...content, messageId: message.id, date: params.date }), deps.now().toISOString(), report.id)
          .run();
      });
    }

    await step.do("open the priority vote", async () => {
      const poll = await openVote(deps, channelId, params.reportKey);
      if (!poll) await deps.discord.sendMessage(channelId, { content: "No open tasks, so there's no priority vote this week." });
    });
  },

  async onFailure(params, { deps }) {
    await deps.db.prepare("UPDATE reports SET status = 'failed' WHERE week_key = ? AND status = 'pending'").bind(params.reportKey).run();
  },
};
