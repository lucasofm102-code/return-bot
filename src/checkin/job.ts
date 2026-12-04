/**
 * The Workflow job for a check-in or /task update:
 *   1. ask Claude to read the update (effort low),
 *   2. validate and apply the task changes, save decisions and expenses as proposals,
 *   3. edit the original reply with what changed (Undo and Confirm buttons),
 *   4. DM teammates whose tasks changed, post to #changelog and refresh the board.
 * Each part is a Workflow step, so a retry never asks Claude twice or applies a change twice.
 */
import { afterChange } from "../after-change";
import type { ClaudeResult } from "../claude/client";
import { checkinUserPrompt, CHECKIN_SYSTEM } from "../claude/prompts";
import { checkinSchema, type CheckinAnalysis } from "../claude/schemas";
import type { Deps } from "../deps";
import { getEvent, listBatchEvents, type EventRecord } from "../db/changelog";
import { listMembers } from "../db/members";
import { followUpInteraction, replyToInteraction } from "../discord/reply";
import { getProposals } from "../proposals";
import { getTask, listTasks } from "../tasks/model";
import { localDate } from "../time";
import type { JobHandler } from "../workflows/runtime";
import type { InteractionRef } from "../workflows/types";
import { applyCheckinAnalysis } from "./apply";
import { buildCheckinReply, changeNotifications, notificationMessage, UNAVAILABLE_MESSAGE } from "./reply";
import { finishCheckin, getCheckin, type CheckinResult, type CheckinRow } from "./store";

export interface CheckinJobParams {
  checkinId: number;
  interaction: InteractionRef;
}

export const checkinBatchId = (checkinId: number) => `checkin-${checkinId}`;

const emptyResult = (): CheckinResult => ({ inProgress: [], next: [], blockers: [], eventIds: [], skipped: [], proposalIds: [] });

async function askClaude(deps: Deps, checkin: CheckinRow): Promise<ClaudeResult<CheckinAnalysis>> {
  const [members, tasks, focusTask] = await Promise.all([
    listMembers(deps.db),
    listTasks(deps.db, { status: "active" }),
    checkin.taskId ? getTask(deps.db, checkin.taskId) : Promise.resolve(null),
  ]);
  const author = members.find((m) => m.userId === checkin.authorId) ?? { userId: checkin.authorId, name: "the author" };
  // A /task update about a finished task still needs that task in the list.
  const taskList = focusTask && !tasks.some((t) => t.id === focusTask.id) ? [focusTask, ...tasks] : tasks;
  return deps.claude.structured({
    purpose: checkin.kind,
    system: CHECKIN_SYSTEM,
    user: checkinUserPrompt({
      today: localDate(new Date(checkin.createdAt), deps.config.timezone),
      author,
      members,
      tasks: taskList,
      text: checkin.text,
      currency: deps.config.currency,
      focusTask,
    }),
    schema: checkinSchema(deps.config.expenseCategories),
    effort: "low",
  });
}

/** Saves the outcome (applied, refused or failed) and returns the updated row. */
async function recordOutcome(deps: Deps, checkin: CheckinRow, answer: ClaudeResult<CheckinAnalysis>): Promise<CheckinRow> {
  const at = deps.now().toISOString();
  if (!answer.ok) {
    const status = answer.reason === "refusal" ? "refused" : "failed";
    await finishCheckin(deps.db, checkin.id, status, { ...emptyResult(), failure: { reason: answer.reason, detail: answer.detail } }, at);
  } else {
    const members = await listMembers(deps.db);
    const applied = await applyCheckinAnalysis(
      answer.data,
      {
        db: deps.db,
        authorId: checkin.authorId,
        today: localDate(new Date(checkin.createdAt), deps.config.timezone),
        members,
        config: deps.config,
      },
      { actor: checkin.authorId, source: "checkin", batchId: checkinBatchId(checkin.id), at, checkinId: checkin.id },
    );
    await finishCheckin(
      deps.db,
      checkin.id,
      "applied",
      { inProgress: answer.data.in_progress, next: answer.data.next, blockers: answer.data.blockers, ...applied },
      at,
    );
  }
  return (await getCheckin(deps.db, checkin.id))!;
}

async function loadEvents(deps: Deps, ids: number[]): Promise<EventRecord[]> {
  const events = await Promise.all(ids.map((id) => getEvent(deps.db, id)));
  return events.filter((e): e is EventRecord => e !== null);
}

export const checkinJob: JobHandler<{ type: "checkin" } & CheckinJobParams> = {
  async run(params, { deps, step }) {
    let checkin = await getCheckin(deps.db, params.checkinId);
    if (!checkin) {
      console.warn(`Check-in ${params.checkinId} not found`);
      return;
    }
    if (checkin.status === "pending") {
      const pending = checkin;
      const answer = await step.do("ask Claude", () => askClaude(deps, pending));
      checkin = await step.do("apply the changes", () => recordOutcome(deps, pending, answer));
    }
    const done = checkin;

    await step.do("reply", async () => {
      const events = await loadEvents(deps, done.result?.eventIds ?? []);
      const proposals = await getProposals(deps.db, done.result?.proposalIds ?? []);
      const reply = buildCheckinReply(done, events, proposals);
      await replyToInteraction(deps, params.interaction, reply.main);
      for (const body of reply.extra) await followUpInteraction(deps, params.interaction, body);
    });

    if (done.status !== "applied" || !done.result?.eventIds.length) return;

    await step.do("tell teammates", async () => {
      const events = await loadEvents(deps, done.result!.eventIds);
      const what = done.kind === "task_update" ? "task update" : "check-in";
      for (const [userId, lines] of changeNotifications(events, done.authorId)) {
        await deps.discord
          .sendDm(userId, { content: notificationMessage(done.authorId, lines, what) })
          .catch((err) => console.warn(`Could not DM ${userId}`, err));
      }
    });

    await step.do("post to #changelog and refresh the board", () =>
      afterChange(deps, checkinBatchId(done.id), `**${done.kind === "task_update" ? "Task update" : "Check-in"}** by <@${done.authorId}>`),
    );
  },

  async onFailure(params, { deps }) {
    const marked = await finishCheckin(deps.db, params.checkinId, "failed", { ...emptyResult(), failure: { reason: "unavailable" } }, deps.now().toISOString());
    if (!marked) return; // it was processed; the reply step has already said what happened
    const partial = await listBatchEvents(deps.db, checkinBatchId(params.checkinId));
    const content = partial.length
      ? `⚠️ I couldn't finish processing this update. Some changes were applied (${partial.map((e) => `E${e.id}`).join(", ")}); see #changelog. Your text is saved.`
      : UNAVAILABLE_MESSAGE;
    await replyToInteraction(deps, params.interaction, { content, embeds: [], components: [] });
  },
};
