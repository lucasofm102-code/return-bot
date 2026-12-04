/**
 * The morning post in #check-in at CHECKIN_TIME: yesterday in brief, what's in progress, the
 * top priorities and what's overdue, with a Check in button.
 *
 * Facts (in progress, overdue) come straight from the database. Claude (effort medium) writes
 * the summary of yesterday and picks the top priorities; its picks are checked against the
 * open tasks. If Claude refuses or fails, the post goes out anyway with a plain summary.
 */
import type { APIEmbed } from "discord-api-types/v10";
import type { ClaudeResult } from "../claude/client";
import { morningUserPrompt, MORNING_SYSTEM } from "../claude/prompts";
import { morningSchema, type MorningAnalysis } from "../claude/schemas";
import type { Deps } from "../deps";
import { listEventsSince, type EventRecord } from "../db/changelog";
import { describeEvent } from "../db/describe";
import { listMembers, memberName, type Member } from "../db/members";
import { getChannelId } from "../db/settings";
import type { MessageBody } from "../discord/api";
import { ButtonStyle } from "../discord/constants";
import { customId } from "../discord/custom-id";
import { fitLines, LIMITS, truncate } from "../discord/limits";
import { ACCENT_INT, button, buttonRows } from "../discord/responses";
import { listTasks, shortDate, taskLine, type Task } from "../tasks/model";
import { addDays, zonedTimeToUtc } from "../time";
import type { JobHandler } from "../workflows/runtime";
import { listCheckinsBetween } from "./store";

export interface MorningJobParams {
  /** Local date (YYYY-MM-DD) the post is for. */
  date: string;
}

export interface MorningData {
  today: string;
  yesterday: string;
  members: Member[];
  open: Task[];
  events: EventRecord[];
  checkins: Array<{ authorId: string; text: string }>;
}

export async function gatherMorning(deps: Deps, today: string): Promise<MorningData> {
  const tz = deps.config.timezone;
  const yesterday = addDays(today, -1);
  const from = zonedTimeToUtc(yesterday, "00:00", tz).toISOString();
  const to = zonedTimeToUtc(today, "00:00", tz).toISOString();
  const [members, open, events, checkins] = await Promise.all([
    listMembers(deps.db),
    listTasks(deps.db, { status: "active" }),
    listEventsSince(deps.db, from, to),
    listCheckinsBetween(deps.db, from, to),
  ]);
  return {
    today,
    yesterday,
    members,
    open,
    events,
    checkins: checkins.slice(-20).map((c) => ({ authorId: c.authorId, text: truncate(c.text, 1500) })),
  };
}

export function morningRequest(data: MorningData) {
  return {
    purpose: "morning_post",
    system: MORNING_SYSTEM,
    user: morningUserPrompt({
      today: data.today,
      yesterday: data.yesterday,
      members: data.members,
      changeLines: data.events.slice(-200).map((e) => describeEvent(e)),
      checkins: data.checkins.map((c) => ({ author: memberName(data.members, c.authorId), text: c.text })),
      tasks: data.open,
    }),
    schema: morningSchema,
    effort: "medium" as const,
  };
}

/** "Yesterday: 2 tasks done, 1 added, 1 check-in." Used when Claude's summary isn't available. */
export function plainYesterday(data: MorningData): string {
  const created = data.events.filter((e) => e.entity === "task" && e.action === "create" && !e.undoOf).length;
  const done = data.events.filter(
    (e) => e.entity === "task" && e.action === "update" && e.after?.status === "done" && e.before?.status !== "done",
  ).length;
  const parts = [
    done ? `${done} task${done === 1 ? "" : "s"} done` : null,
    created ? `${created} added` : null,
    data.checkins.length ? `${data.checkins.length} check-in${data.checkins.length === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return parts.length ? `${parts.join(", ")}.` : "A quiet day: no changes were recorded.";
}

/** Claude's picks that are real, open tasks (at most three); otherwise the top of the list. */
export function pickPriorities(data: MorningData, analysis: MorningAnalysis | null): Array<{ task: Task; why: string | null }> {
  const byId = new Map(data.open.map((t) => [t.id, t]));
  const picked: Array<{ task: Task; why: string | null }> = [];
  for (const p of analysis?.top_priorities ?? []) {
    const task = byId.get(p.task_id);
    if (!task || picked.some((x) => x.task.id === task.id)) continue;
    picked.push({ task, why: truncate(p.why.trim(), 120) || null });
    if (picked.length === 3) break;
  }
  if (picked.length) return picked;
  return data.open
    .filter((t) => t.status !== "blocked")
    .slice(0, 3)
    .map((task) => ({ task, why: null }));
}

function section(title: string, lines: string[], empty: string, max = 10): string[] {
  if (lines.length === 0) return [`**${title}**`, empty];
  const shown = lines.slice(0, max);
  if (lines.length > max) shown.push(`…and ${lines.length - max} more`);
  return [`**${title}** (${lines.length})`, ...shown];
}

export function buildMorningPost(data: MorningData, answer: ClaudeResult<MorningAnalysis> | null): MessageBody {
  const analysis = answer?.ok ? answer.data : null;
  const inProgress = data.open.filter((t) => t.status === "in_progress");
  const overdue = data.open.filter((t) => t.dueDate && t.dueDate < data.today);
  const priorities = pickPriorities(data, analysis);

  const lines = [
    "**Yesterday**",
    analysis ? truncate(analysis.yesterday.trim(), 800) : plainYesterday(data),
    "",
    ...section("In progress", inProgress.map((t) => taskLine(t, data.today)), "Nothing in progress."),
    "",
    "**Top priorities**",
    ...(priorities.length ? priorities.map((p) => `${taskLine(p.task, data.today)}${p.why ? ` — ${p.why}` : ""}`) : ["No open tasks."]),
    "",
    ...section("Overdue", overdue.map((t) => taskLine(t, data.today)), "Nothing overdue. 👌"),
    "",
    "Press **Check in** (or use `/checkin`) to say what you did, what's next and what's blocking you.",
  ];
  const embed: APIEmbed = {
    title: `Good morning · ${shortDate(data.today)}`,
    description: fitLines(lines, LIMITS.embedDescription, (n) => `…${n} more line(s)`),
    color: ACCENT_INT,
  };
  return { content: "", embeds: [embed], components: buttonRows([button(customId("checkin-open"), "Check in", ButtonStyle.Primary)]) };
}

export const morningJob: JobHandler<{ type: "morning_post" } & MorningJobParams> = {
  async run(params, { deps, step }) {
    const channelId = await getChannelId(deps.db, "check-in");
    if (!channelId) {
      console.warn("No #check-in channel yet (run /setup); skipping the morning post");
      return;
    }
    const answer = await step
      .do("ask Claude", async () => {
        const result = await deps.claude.structured(morningRequest(await gatherMorning(deps, params.date)));
        if (!result.ok) console.warn(`Morning post: Claude gave no usable answer (${result.reason}); posting without it`);
        return result;
      })
      .catch((err) => {
        console.error("Morning post: Claude failed after retries; posting without it", err);
        return null;
      });
    await step.do("post in #check-in", async () => {
      await deps.discord.sendMessage(channelId, buildMorningPost(await gatherMorning(deps, params.date), answer));
    });
  },
};
