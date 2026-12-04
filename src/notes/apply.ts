/**
 * Checks Claude's notes against the database before anything is saved. Proposed decisions,
 * expenses and tasks become proposals (nothing is created until someone confirms); anything
 * that fails a check is skipped and reported.
 */
import { validateProposals, type ValidationContext } from "../checkin/apply";
import type { Skipped } from "../checkin/store";
import type { NotesAnalysis, ProposedTask } from "../claude/schemas";
import { truncate } from "../discord/limits";
import { createProposals, type ProposalInput } from "../proposals";
import { isIsoDate } from "../time";
import { MAX_DESCRIPTION, MAX_TITLE } from "../tasks/model";

export function validateTaskProposals(tasks: ProposedTask[], ctx: ValidationContext): { proposals: ProposalInput[]; skipped: Skipped[] } {
  const team = new Set(ctx.members.map((m) => m.userId));
  const proposals: ProposalInput[] = [];
  const skipped: Skipped[] = [];
  for (const t of tasks) {
    const title = t.title.trim();
    const label = `task “${truncate(title, 60)}”`;
    if (!title) {
      skipped.push({ change: "task", reason: "no title" });
      continue;
    }
    if (t.assignee_id && !team.has(t.assignee_id)) {
      skipped.push({ change: label, reason: `<@${t.assignee_id}> isn't a team member` });
      continue;
    }
    if (t.due_date && !isIsoDate(t.due_date)) {
      skipped.push({ change: label, reason: `"${t.due_date}" isn't a real date` });
      continue;
    }
    proposals.push({
      kind: "task",
      payload: {
        title: truncate(title, MAX_TITLE),
        description: t.description?.trim() ? truncate(t.description.trim(), MAX_DESCRIPTION) : null,
        assigneeId: t.assignee_id ?? null,
        priority: t.priority ?? "medium",
        dueDate: t.due_date ?? null,
        groupLabel: null,
      },
    });
  }
  return { proposals, skipped };
}

export async function saveNotesProposals(
  analysis: NotesAnalysis,
  ctx: ValidationContext,
  noteId: number,
  at: string,
): Promise<{ proposalIds: number[]; skipped: Skipped[] }> {
  const money = await validateProposals(analysis, ctx);
  const tasks = validateTaskProposals(analysis.tasks, ctx);
  // Order on the message: tasks first, then decisions, then expenses.
  const decisions = money.proposals.filter((p) => p.kind === "decision");
  const expenses = money.proposals.filter((p) => p.kind === "expense");
  const proposals = await createProposals(ctx.db, "notes", noteId, [...tasks.proposals, ...decisions, ...expenses], at);
  return { proposalIds: proposals.map((p) => p.id), skipped: [...tasks.skipped, ...money.skipped] };
}
