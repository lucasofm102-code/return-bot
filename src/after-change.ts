/**
 * What happens after any change: one #changelog message for the action, and a fresh task board.
 * Runs in the background (waitUntil or a Workflow step) so replies stay fast.
 */
import type { Deps } from "./deps";
import { listBatchEvents, type EventRecord } from "./db/changelog";
import { describeEvent, sourceLabel } from "./db/describe";
import { getChannelId } from "./db/settings";
import { chunkLines, LIMITS } from "./discord/limits";
import { refreshBoard } from "./tasks/board";

export function changelogMessages(events: EventRecord[], header: string): string[] {
  if (events.length === 0) return [];
  const lines = [header, ...events.map((e) => `• ${describeEvent(e)}`)];
  return chunkLines(lines, LIMITS.content);
}

export async function postChangelog(deps: Deps, batchId: string, header?: string, known?: EventRecord[]): Promise<void> {
  const channelId = await getChannelId(deps.db, "changelog");
  if (!channelId) return;
  const events = known ?? (await listBatchEvents(deps.db, batchId));
  if (events.length === 0) return;
  const first = events[0]!;
  const title = header ?? `**${sourceLabel(first.source)}** by ${first.actor === "system" ? "the bot" : `<@${first.actor}>`}`;
  for (const content of changelogMessages(events, title)) {
    await deps.discord.sendMessage(channelId, { content });
  }
}

/**
 * Posts the changelog entry for a batch and, if a task changed, refreshes the board.
 * Errors are logged, not thrown.
 */
export async function afterChange(deps: Deps, batchId: string, header?: string): Promise<void> {
  const events = await listBatchEvents(deps.db, batchId).catch((err) => {
    console.error("Reading the change log failed", err);
    return null;
  });
  await postChangelog(deps, batchId, header, events ?? undefined).catch((err) => console.error("Posting to #changelog failed", err));
  if (events && !events.some((e) => e.entity === "task")) return;
  await refreshBoard(deps).catch((err) => console.error("Refreshing the task board failed", err));
}
