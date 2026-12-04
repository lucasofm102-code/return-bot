/** /decide, /decisions, /decision revoke, and confirming decision proposals. */
import { afterChange } from "../after-change";
import type { Deps } from "../deps";
import { getChannelId } from "../db/settings";
import { addDecision, decisionLine, getDecision, revokeDecision, searchDecisions, type Decision } from "../decisions/model";
import { fitLines, LIMITS, truncate } from "../discord/limits";
import { ACCENT_INT, ephemeral } from "../discord/responses";
import type { ProposalApplier } from "../proposals";
import { getTask } from "../tasks/model";
import type { CommandHandler } from "./context";
import { changeMeta, changeReply } from "./tasks";

export async function postToDecisions(deps: Deps, content: string): Promise<void> {
  const channelId = await getChannelId(deps.db, "decisions");
  if (channelId) await deps.discord.sendMessage(channelId, { content }).catch((err) => console.warn("Could not post in #decisions", err));
}

export function decisionAnnouncement(d: Decision, by: string, how = "recorded"): string {
  return truncate(`🧭 **Decision #${d.id}** ${how} by <@${by}>${d.taskId ? ` (task #${d.taskId})` : ""}\n> ${d.text.replace(/\n/g, "\n> ")}`, LIMITS.content);
}

const decide: CommandHandler = async (ctx, options) => {
  const text = options.string("text")?.trim();
  if (!text) return ephemeral("Please write the decision.");
  const taskId = options.integer("task") ?? null;
  if (taskId !== null && !(await getTask(ctx.deps.db, taskId))) return ephemeral(`There's no task #${taskId}.`);
  const meta = changeMeta(ctx.deps, ctx.user.id, "decision");
  const { decision, eventId } = await addDecision(ctx.deps.db, { text, taskId }, meta);
  ctx.waitUntil(afterChange(ctx.deps, meta.batchId));
  ctx.waitUntil(postToDecisions(ctx.deps, decisionAnnouncement(decision, ctx.user.id)));
  return changeReply([`Recorded decision #${decision.id}. It's posted in #decisions.`], [eventId]);
};

const decisionsList: CommandHandler = async (ctx, options) => {
  const search = options.string("search")?.trim();
  const limit = Math.min(Math.max(options.integer("last") ?? 10, 1), 25);
  const includeRevoked = options.boolean("include_revoked") ?? false;
  const decisions = await searchDecisions(ctx.deps.db, { search, limit, includeRevoked });
  const title = search ? `Decisions matching “${truncate(search, 50)}”` : `Last ${limit} decisions`;
  return ephemeral("", {
    embeds: [
      {
        title: `${title} (${decisions.length})`,
        description: decisions.length ? fitLines(decisions.map(decisionLine), LIMITS.embedDescription, (n) => `…and ${n} more`) : "No decisions found.",
        color: ACCENT_INT,
        footer: { text: includeRevoked ? "Including revoked decisions" : "Revoked decisions hidden (include_revoked: True to show them)" },
      },
    ],
  });
};

const decisionRevoke: CommandHandler = async (ctx, options) => {
  const id = options.integer("id");
  const reason = options.string("reason")?.trim();
  if (id === undefined) return ephemeral("Please give the decision number.");
  if (!reason) return ephemeral("Please give a reason.");
  const decision = await getDecision(ctx.deps.db, id);
  if (!decision) return ephemeral(`There's no decision #${id}.`);
  if (decision.status === "revoked") return ephemeral(`Decision #${id} was already revoked: ${decision.revokedReason ?? "no reason given"}.`);
  const meta = changeMeta(ctx.deps, ctx.user.id, "decision");
  const result = await revokeDecision(ctx.deps.db, decision, reason, meta);
  if (result.kind !== "updated") return ephemeral(`Decision #${id} couldn't be revoked. Try again.`);
  ctx.waitUntil(afterChange(ctx.deps, meta.batchId));
  ctx.waitUntil(postToDecisions(ctx.deps, truncate(`↩️ **Decision #${id} revoked** by <@${ctx.user.id}>: ${reason}\n> ~~${truncate(decision.text, 300)}~~`, LIMITS.content)));
  return changeReply([`Revoked decision #${id}. It stays on record, marked revoked.`], [result.eventId]);
};

/** Confirm on a decision proposal: checks the linked task still exists, then records it. */
export const decisionApplier: ProposalApplier = async (deps, proposal, actor, batchId) => {
  if (proposal.kind !== "decision") return { ok: false, message: "this isn't a decision" };
  const { text, taskId } = proposal.payload;
  if (taskId !== null && !(await getTask(deps.db, taskId))) return { ok: false, message: `task #${taskId} no longer exists.` };
  const meta = { ...changeMeta(deps, actor, "proposal"), source: "proposal" as const, ...(batchId ? { batchId } : {}) };
  const { decision } = await addDecision(deps.db, { text, taskId }, meta);
  return {
    ok: true,
    entityId: decision.id,
    batchId: meta.batchId,
    label: `decision #${decision.id}`,
    after: () => postToDecisions(deps, decisionAnnouncement(decision, actor, "confirmed")),
  };
};

export const decisionCommands: Record<string, CommandHandler> = {
  decide,
  decisions: decisionsList,
  "decision revoke": decisionRevoke,
};
