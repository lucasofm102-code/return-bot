/**
 * The weekly priority vote. Two multi-select menus ("High priority", "Low priority") over up to
 * 25 open tasks, oldest first. People can change their picks until the vote closes after
 * VOTE_HOURS. Then, for each task, with V = everyone who used the menus:
 *   - picked as high by at least half of V and as low by at least half of V: keeps its priority
 *   - picked as high by at least half of V: High
 *   - picked as low by at least half of V: Low
 *   - otherwise: Medium
 * Nobody voting at all changes nothing. Changes go through the change log with source "vote".
 */
import { afterChange } from "../after-change";
import type { Deps } from "../deps";
import { listMembers, memberName, type Member } from "../db/members";
import type { MessageBody } from "../discord/api";
import { ButtonStyle, ComponentType } from "../discord/constants";
import { customId } from "../discord/custom-id";
import { fitLines, LIMITS, truncate } from "../discord/limits";
import { button } from "../discord/responses";
import { changeTask, getTasks, PRIORITY_LABEL, rowToTask, shortDate, type Priority, type Task } from "../tasks/model";

export type Choice = "high" | "low";
export type Outcome = Priority | "keep";

export interface Poll {
  id: number;
  weekKey: string;
  channelId: string | null;
  messageId: string | null;
  taskIds: number[];
  openedAt: string;
  closesAt: string;
  status: "open" | "closed";
}

function rowToPoll(r: Record<string, unknown>): Poll {
  return {
    id: Number(r.id),
    weekKey: String(r.week_key),
    channelId: (r.channel_id as string | null) ?? null,
    messageId: (r.message_id as string | null) ?? null,
    taskIds: JSON.parse(String(r.task_ids_json)) as number[],
    openedAt: String(r.opened_at),
    closesAt: String(r.closes_at),
    status: r.status as Poll["status"],
  };
}

export async function getPoll(db: D1Database, id: number): Promise<Poll | null> {
  const row = await db.prepare("SELECT * FROM polls WHERE id = ?").bind(id).first<Record<string, unknown>>();
  return row ? rowToPoll(row) : null;
}

/** Up to 25 open tasks, oldest first. */
export async function voteCandidates(db: D1Database): Promise<Task[]> {
  const { results } = await db
    .prepare("SELECT * FROM tasks WHERE status != 'done' ORDER BY created_at, id LIMIT ?")
    .bind(LIMITS.selectOptions)
    .all<Record<string, unknown>>();
  return results.map(rowToTask);
}

const unix = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

export function voteMessage(poll: Poll, tasks: Task[], members: Member[]): MessageBody {
  const options = tasks.map((t) => ({
    label: truncate(`#${t.id} ${t.title}`, 100),
    value: String(t.id),
    description: truncate(
      [`now ${t.priority}`, t.assigneeId ? memberName(members, t.assigneeId) : "unassigned", t.dueDate ? `due ${shortDate(t.dueDate)}` : null]
        .filter(Boolean)
        .join(" · "),
      100,
    ),
  }));
  const menu = (choice: Choice, placeholder: string) => ({
    type: ComponentType.ActionRow,
    components: [
      {
        type: ComponentType.StringSelect,
        custom_id: customId("vote", poll.id, choice),
        placeholder,
        min_values: 0,
        max_values: options.length,
        options,
      },
    ],
  });
  const closes = unix(poll.closesAt);
  return {
    content: [
      `**Priority vote** · open until <t:${closes}:f> (<t:${closes}:R>)`,
      "Pick the tasks that should be **high** and those that should be **low** priority. You can change your picks until the vote closes.",
      "When it closes, a task becomes High if at least half of the voters picked it as high, Low if at least half picked it as low, and Medium otherwise. A task picked both ways by half keeps its priority.",
    ].join("\n"),
    components: [
      menu("high", "High priority"),
      menu("low", "Low priority"),
      { type: ComponentType.ActionRow, components: [button(customId("vote-mine", poll.id), "Show my vote", ButtonStyle.Secondary)] },
    ],
  };
}

/** Creates the poll and posts its message once per key (safe to call again). */
export async function openVote(deps: Deps, channelId: string, weekKey: string): Promise<Poll | null> {
  let row = await deps.db.prepare("SELECT * FROM polls WHERE week_key = ?").bind(weekKey).first<Record<string, unknown>>();
  if (!row) {
    const tasks = await voteCandidates(deps.db);
    if (tasks.length === 0) return null;
    const now = deps.now();
    const closesAt = new Date(now.getTime() + deps.config.voteHours * 3_600_000).toISOString();
    row = await deps.db
      .prepare("INSERT INTO polls (week_key, channel_id, task_ids_json, opened_at, closes_at, status) VALUES (?, ?, ?, ?, ?, 'open') RETURNING *")
      .bind(weekKey, channelId, JSON.stringify(tasks.map((t) => t.id)), now.toISOString(), closesAt)
      .first<Record<string, unknown>>();
  }
  const poll = rowToPoll(row!);
  if (poll.messageId) return poll;
  const tasks = [...(await getTasks(deps.db, poll.taskIds)).values()].sort((a, b) => poll.taskIds.indexOf(a.id) - poll.taskIds.indexOf(b.id));
  const message = await deps.discord.sendMessage(channelId, voteMessage(poll, tasks, await listMembers(deps.db)));
  await deps.db.prepare("UPDATE polls SET message_id = ? WHERE id = ?").bind(message.id, poll.id).run();
  return { ...poll, messageId: message.id };
}

// --- Voting ---------------------------------------------------------------------------

export interface VoterPicks {
  high: number[];
  low: number[];
}

export async function voterPicks(db: D1Database, pollId: number, voterId: string): Promise<VoterPicks> {
  const { results } = await db
    .prepare("SELECT choice, task_id FROM votes WHERE poll_id = ? AND voter_id = ? ORDER BY task_id")
    .bind(pollId, voterId)
    .all<{ choice: Choice; task_id: number }>();
  return {
    high: results.filter((r) => r.choice === "high").map((r) => r.task_id),
    low: results.filter((r) => r.choice === "low").map((r) => r.task_id),
  };
}

export type VoteResult = { ok: true; picks: VoterPicks } | { ok: false; message: string };

/**
 * Replaces one voter's picks in one menu. A task picked in this menu is removed from the
 * voter's other menu, so each task is high, low or neither for each voter.
 */
export async function recordVote(deps: Deps, pollId: number, voterId: string, choice: Choice, values: string[]): Promise<VoteResult> {
  const poll = await getPoll(deps.db, pollId);
  if (!poll) return { ok: false, message: "That vote no longer exists." };
  const now = deps.now();
  if (poll.status !== "open" || now.toISOString() >= poll.closesAt) return { ok: false, message: "This vote has closed." };
  const ids = [...new Set(values.map(Number))];
  if (ids.some((id) => !poll.taskIds.includes(id))) return { ok: false, message: "That task isn't part of this vote." };

  const at = now.toISOString();
  const stmts = [
    deps.db
      .prepare(
        `DELETE FROM votes WHERE poll_id = ? AND voter_id = ? AND (choice = ? OR task_id IN (${ids.map(() => "?").join(", ") || "NULL"}))`,
      )
      .bind(pollId, voterId, choice, ...ids),
    ...ids.map((id) =>
      deps.db.prepare("INSERT INTO votes (poll_id, voter_id, choice, task_id, updated_at) VALUES (?, ?, ?, ?, ?)").bind(pollId, voterId, choice, id, at),
    ),
    deps.db
      .prepare(
        "INSERT INTO poll_voters (poll_id, voter_id, updated_at) VALUES (?, ?, ?) ON CONFLICT(poll_id, voter_id) DO UPDATE SET updated_at = excluded.updated_at",
      )
      .bind(pollId, voterId, at),
  ];
  await deps.db.batch(stmts);
  return { ok: true, picks: await voterPicks(deps.db, pollId, voterId) };
}

export function picksSummary(picks: VoterPicks, closesAt: string): string {
  const list = (ids: number[]) => (ids.length ? ids.map((id) => `#${id}`).join(", ") : "none");
  return `Your vote: **High** ${list(picks.high)} · **Low** ${list(picks.low)}. You can change it until <t:${unix(closesAt)}:R>.`;
}

// --- Counting ---------------------------------------------------------------------------

export interface TaskTally {
  taskId: number;
  high: number;
  low: number;
  outcome: Outcome;
}

/** The counting rule for one poll (see the top of this file). */
export function tallyVotes(taskIds: number[], voterCount: number, votes: Array<{ choice: Choice; taskId: number }>): TaskTally[] {
  return taskIds.map((taskId) => {
    const high = votes.filter((v) => v.taskId === taskId && v.choice === "high").length;
    const low = votes.filter((v) => v.taskId === taskId && v.choice === "low").length;
    let outcome: Outcome;
    if (voterCount === 0) outcome = "keep";
    else {
      const highWins = high > 0 && high * 2 >= voterCount;
      const lowWins = low > 0 && low * 2 >= voterCount;
      outcome = highWins && lowWins ? "keep" : highWins ? "high" : lowWins ? "low" : "medium";
    }
    return { taskId, high, low, outcome };
  });
}

export interface PollResult {
  voters: number;
  tallies: Array<TaskTally & { from: Priority | null; to: Priority | null; title: string | null }>;
}

export const voteBatchId = (pollId: number) => `vote-${pollId}`;

/**
 * Closes a poll and applies the outcome. Applying is repeatable (setting a priority it
 * already has changes nothing), so it happens before the poll is marked closed: a crash in
 * between just means the next tick finishes the job.
 */
export async function closePoll(deps: Deps, poll: Poll): Promise<PollResult | null> {
  const [{ results: voters }, { results: votes }] = await Promise.all([
    deps.db.prepare("SELECT voter_id FROM poll_voters WHERE poll_id = ?").bind(poll.id).all<{ voter_id: string }>(),
    deps.db.prepare("SELECT choice, task_id FROM votes WHERE poll_id = ?").bind(poll.id).all<{ choice: Choice; task_id: number }>(),
  ]);
  const tallies = tallyVotes(
    poll.taskIds,
    voters.length,
    votes.map((v) => ({ choice: v.choice, taskId: v.task_id })),
  );
  const tasks = await getTasks(deps.db, poll.taskIds);
  const at = deps.now().toISOString();
  const meta = { actor: "system", source: "vote" as const, batchId: voteBatchId(poll.id), at };
  const result: PollResult = { voters: voters.length, tallies: [] };

  for (const t of tallies) {
    const task = tasks.get(t.taskId);
    let to: Priority | null = task?.priority ?? null;
    if (task && task.status !== "done" && t.outcome !== "keep" && t.outcome !== task.priority) {
      const changed = await changeTask(deps.db, task, { priority: t.outcome }, meta);
      if (changed.kind === "updated") to = t.outcome;
    }
    result.tallies.push({ ...t, from: task?.priority ?? null, to, title: task?.title ?? null });
  }

  const claimed = await deps.db
    .prepare("UPDATE polls SET status = 'closed', closed_at = ?, result_json = ? WHERE id = ? AND status = 'open'")
    .bind(at, JSON.stringify(result), poll.id)
    .run();
  if (claimed.meta.changes !== 1) return null; // closed by another run
  return result;
}

export function resultsMessage(result: PollResult): string {
  const lines = [`**Priority vote results** · ${result.voters} voter${result.voters === 1 ? "" : "s"}`];
  if (result.voters === 0) {
    lines.push("Nobody voted, so no priorities changed.");
    return lines.join("\n");
  }
  const counts = (t: TaskTally) => `${t.high} high, ${t.low} low`;
  const changed = result.tallies.filter((t) => t.title && t.from !== t.to);
  const same = result.tallies.filter((t) => t.title && t.from === t.to);
  if (changed.length) {
    lines.push("", "**Changed**", ...changed.map((t) => `• #${t.taskId} ${truncate(t.title!, 80)}: ${PRIORITY_LABEL[t.from!]} → ${PRIORITY_LABEL[t.to!]} (${counts(t)})`));
  }
  if (same.length) {
    lines.push(
      "",
      "**Unchanged**",
      ...same.map((t) => `• #${t.taskId} ${truncate(t.title!, 80)}: stays ${PRIORITY_LABEL[t.to!]} (${counts(t)}${t.outcome === "keep" ? ", split vote" : ""})`),
    );
  }
  return fitLines(lines, LIMITS.content, (n) => `…and ${n} more. See #changelog.`);
}

/** Called on every cron tick: closes polls whose time is up. */
export async function closeDuePolls(deps: Deps): Promise<number> {
  const { results } = await deps.db
    .prepare("SELECT * FROM polls WHERE status = 'open' AND closes_at <= ? ORDER BY id")
    .bind(deps.now().toISOString())
    .all<Record<string, unknown>>();
  let closed = 0;
  for (const row of results) {
    const poll = rowToPoll(row);
    const result = await closePoll(deps, poll);
    if (!result) continue;
    closed++;
    if (poll.channelId) {
      if (poll.messageId) {
        await deps.discord
          .editMessage(poll.channelId, poll.messageId, { content: "**Priority vote** · closed. The results are below.", components: [] })
          .catch((err) => console.warn("Could not close the vote message", err));
      }
      await deps.discord
        .sendMessage(poll.channelId, { content: resultsMessage(result) })
        .catch((err) => console.error("Could not post the vote results", err));
    }
    await afterChange(deps, voteBatchId(poll.id), "**Priority vote** results");
  }
  return closed;
}
