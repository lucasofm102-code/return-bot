import { checkinJob } from "../checkin/job";
import { morningJob } from "../checkin/morning";
import { notesJob } from "../notes/job";
import { weeklyJob } from "../weekly/job";
import type { JobContext, JobHandler } from "./runtime";
import type { JobMap, JobParams, JobType } from "./types";

type Handlers = { [K in JobType]: JobHandler<{ type: K } & JobMap[K]> };

/** Each feature registers its Claude job handler here. */
export const jobHandlers: Handlers = {
  checkin: checkinJob,
  morning_post: morningJob,
  weekly_report: weeklyJob,
  notes: notesJob,
};

export async function runJob(params: JobParams, ctx: JobContext): Promise<void> {
  const type = (params as { type: string }).type;
  const handler = (jobHandlers as Record<string, JobHandler<JobParams> | undefined>)[type];
  if (!handler) throw new Error(`Unknown job type: ${type}`);
  try {
    await handler.run(params, ctx);
  } catch (err) {
    console.error(`Job ${type} (${ctx.instanceId}) failed`, err);
    if (handler.onFailure) {
      await ctx.step
        .do("tell the team it failed", () => handler.onFailure!(params, ctx, err), { retries: 1 })
        .catch((e) => console.error("Could not report the failure", e));
    }
    throw err;
  }
}
