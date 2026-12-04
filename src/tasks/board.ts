/**
 * The pinned task board in #tasks. Rebuilt and edited after every change. Open tasks are
 * grouped by priority; long boards are split across up to MAX_PAGES messages (embeds of up to
 * 4,096 characters each) and anything beyond that is summarised as "…and N more".
 */
import type { APIEmbed } from "discord-api-types/v10";
import type { Deps } from "../deps";
import { DiscordApiError } from "../discord/api";
import { chunkLines, fitLines, LIMITS } from "../discord/limits";
import { ACCENT_INT } from "../discord/responses";
import { getChannelId, getJsonSetting, setSetting } from "../db/settings";
import { localDate } from "../time";
import { listTasks, PRIORITIES, PRIORITY_LABEL, taskLine, type Task } from "./model";

export const BOARD_SETTING = "board:messages";
export const MAX_PAGES = 4;
const PAGE_CHARS = 4000; // under the 4,096 embed limit

export function renderBoard(tasks: Task[], today: string): string[] {
  const active = tasks.filter((t) => t.status !== "done");
  if (active.length === 0) return ["No open tasks. 🎉"];

  const lines: string[] = [];
  for (const p of PRIORITIES) {
    const group = active.filter((t) => t.priority === p);
    if (group.length === 0) continue;
    if (lines.length) lines.push("");
    lines.push(`**${PRIORITY_LABEL[p]} priority** (${group.length})`);
    for (const t of group) lines.push(taskLine(t, today));
  }

  const pages = chunkLines(lines, PAGE_CHARS);
  if (pages.length <= MAX_PAGES) return pages;

  // Too long: keep the first pages whole and fit what we can on the last one.
  const kept = pages.slice(0, MAX_PAGES - 1);
  const usedLines = kept.join("\n").split("\n").length;
  const rest = lines.slice(usedLines);
  const hiddenTasks = (n: number) => rest.slice(rest.length - n).filter((l) => /#\d+ /.test(l)).length;
  kept.push(fitLines(rest, PAGE_CHARS, (n) => `…and ${hiddenTasks(n)} more. Use /tasks to see everything.`));
  return kept;
}

function boardEmbed(page: string, index: number, total: number, now: Date): APIEmbed {
  return {
    title: total > 1 ? `Task board (${index + 1}/${total})` : "Task board",
    description: page.slice(0, LIMITS.embedDescription),
    color: ACCENT_INT,
    footer: { text: "Updated automatically after every change" },
    timestamp: now.toISOString(),
  };
}

/** Rebuilds the board. Does nothing until /setup has stored the #tasks channel. */
export async function refreshBoard(deps: Deps): Promise<void> {
  const channelId = await getChannelId(deps.db, "tasks");
  if (!channelId) return;
  const now = deps.now();
  const pages = renderBoard(await listTasks(deps.db, { status: "active" }), localDate(now, deps.config.timezone));
  const existing = await getJsonSetting<string[]>(deps.db, BOARD_SETTING, []);
  const ids: string[] = [];

  for (let i = 0; i < pages.length; i++) {
    const body = { content: "", embeds: [boardEmbed(pages[i]!, i, pages.length, now)] };
    const oldId = existing[i];
    if (oldId) {
      try {
        await deps.discord.editMessage(channelId, oldId, body);
        ids.push(oldId);
        continue;
      } catch (err) {
        if (!(err instanceof DiscordApiError && err.status === 404)) throw err;
        // The message was deleted by hand: post a new one below.
      }
    }
    const msg = await deps.discord.sendMessage(channelId, body);
    ids.push(msg.id);
    try {
      await deps.discord.pinMessage(channelId, msg.id);
    } catch (err) {
      console.warn("Could not pin the task board (does the bot have the Pin Messages permission?)", err);
    }
  }
  // Remove pages that are no longer needed.
  for (const oldId of existing.slice(pages.length)) {
    await deps.discord.deleteMessage(channelId, oldId).catch((err) => console.warn("Could not delete an old board page", err));
  }
  await setSetting(deps.db, BOARD_SETTING, JSON.stringify(ids), now);
}
