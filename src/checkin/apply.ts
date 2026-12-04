/**
 * Turns Claude's reading of a check-in into real changes, after checking every suggestion
 * against the database: task IDs must exist, assignees and payers must be team members, and
 * dates must be real dates. Anything that fails is skipped and reported, never applied.
 *
 * Task changes are applied straight away through the change log (source "checkin"), so each
 * one can be undone. Decisions and expenses only become proposals that a person confirms.
 *
 * Applying is safe to repeat (a retried Workflow step): changes already in the change log for
 * this check-in's batch are found and reused instead of being applied twice.
 */
import type { CheckinAnalysis, ProposedExpense, TaskChange } from "../claude/schemas";
import type { Config } from "../config";
import type { Member } from "../db/members";
import { truncate } from "../discord/limits";
import { createProposals, type ProposalInput } from "../proposals";
import { isIsoDate } from "../time";
import { addTask, changeTask, getTask, getTasks, MAX_TITLE, normaliseBlockedBy, type NewTask, type TaskPatch } from "../tasks/model";
import type { Skipped } from "./store";

export interface ValidationContext {
  db: D1Database;
  authorId: string;
  today: string;
  members: Member[];
  config: Config;
}

export interface ValidatedChanges {
  creates: NewTask[];
  /** One merged patch per task, in the order the tasks were first mentioned. */
  updates: Map<number, TaskPatch>;
  skipped: Skipped[];
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

export function describeChange(c: TaskChange): string {
  switch (c.action) {
    case "create":
      return `create “${truncate((c.title ?? "").trim(), 60)}”`;
    case "assign":
      return `assign #${c.task_id ?? "?"}${c.assignee_id ? ` to <@${c.assignee_id}>` : ""}`;
    case "priority":
      return `set #${c.task_id ?? "?"} to ${c.priority ?? "?"} priority`;
    case "due":
      return `set #${c.task_id ?? "?"} due ${c.due_date ?? "none"}`;
    case "block":
      return `block #${c.task_id ?? "?"}`;
    default:
      return `${c.action} #${c.task_id ?? "?"}`;
  }
}

export async function validateTaskChanges(changes: TaskChange[], ctx: ValidationContext): Promise<ValidatedChanges> {
  const team = new Set(ctx.members.map((m) => m.userId));
  const tasks = await getTasks(
    ctx.db,
    changes.map((c) => c.task_id).filter((id): id is number => typeof id === "number" && Number.isInteger(id)),
  );
  const out: ValidatedChanges = { creates: [], updates: new Map(), skipped: [] };
  const skip = (c: TaskChange, reason: string) => out.skipped.push({ change: describeChange(c), reason });

  for (const c of changes) {
    if (c.action === "create") {
      const title = c.title?.trim();
      if (!title) {
        skip(c, "no title");
        continue;
      }
      if (c.assignee_id && !team.has(c.assignee_id)) {
        skip(c, `<@${c.assignee_id}> isn't a team member`);
        continue;
      }
      if (c.due_date && !isIsoDate(c.due_date)) {
        skip(c, `"${c.due_date}" isn't a real date`);
        continue;
      }
      out.creates.push({ title, assigneeId: c.assignee_id ?? null, priority: c.priority ?? "medium", dueDate: c.due_date ?? null });
      continue;
    }

    if (c.task_id === null || !Number.isInteger(c.task_id)) {
      skip(c, "no task number");
      continue;
    }
    const task = tasks.get(c.task_id);
    if (!task) {
      skip(c, `there's no task #${c.task_id}`);
      continue;
    }
    const patch: TaskPatch = { ...(out.updates.get(task.id) ?? {}) };
    switch (c.action) {
      case "start":
        patch.status = "in_progress";
        if (!task.assigneeId && patch.assigneeId === undefined) patch.assigneeId = ctx.authorId;
        break;
      case "done":
        patch.status = "done";
        break;
      case "assign":
        if (!c.assignee_id) {
          skip(c, "no assignee given");
          continue;
        }
        if (!team.has(c.assignee_id)) {
          skip(c, `<@${c.assignee_id}> isn't a team member`);
          continue;
        }
        patch.assigneeId = c.assignee_id;
        break;
      case "priority":
        if (!c.priority) {
          skip(c, "no priority given");
          continue;
        }
        patch.priority = c.priority;
        break;
      case "due":
        if (c.due_date !== null && !isIsoDate(c.due_date)) {
          skip(c, `"${c.due_date}" isn't a real date`);
          continue;
        }
        patch.dueDate = c.due_date;
        break;
      case "block": {
        const by = await normaliseBlockedBy(ctx.db, c.blocked_by ?? "", task.id);
        if (!by.ok) {
          skip(c, c.blocked_by?.trim() ? lowerFirst(by.message.replace(/\.$/, "")) : "no blocker given");
          continue;
        }
        patch.status = "blocked";
        patch.blockedBy = by.value;
        break;
      }
    }
    out.updates.set(task.id, patch);
  }
  return out;
}

export async function validateProposals(
  analysis: Pick<CheckinAnalysis, "decisions" | "expenses">,
  ctx: ValidationContext,
): Promise<{ proposals: ProposalInput[]; skipped: Skipped[] }> {
  const team = new Set(ctx.members.map((m) => m.userId));
  const proposals: ProposalInput[] = [];
  const skipped: Skipped[] = [];
  const linked = await getTasks(
    ctx.db,
    analysis.decisions.map((d) => d.task_id).filter((id): id is number => typeof id === "number" && Number.isInteger(id)),
  );

  for (const d of analysis.decisions) {
    const text = d.text.trim();
    const label = `decision “${truncate(text, 60)}”`;
    if (!text) continue;
    if (d.task_id !== null && !linked.has(d.task_id)) {
      skipped.push({ change: label, reason: `there's no task #${d.task_id}` });
      continue;
    }
    proposals.push({ kind: "decision", payload: { text: truncate(text, 1000), taskId: d.task_id } });
  }

  for (const e of analysis.expenses) {
    const result = validateExpense(e, ctx, team);
    if (result.ok) proposals.push({ kind: "expense", payload: result.payload });
    else skipped.push({ change: `expense “${truncate(e.note, 40)}”`, reason: result.reason });
  }
  return { proposals, skipped };
}

export function validateExpense(
  e: ProposedExpense,
  ctx: Pick<ValidationContext, "authorId" | "today" | "config">,
  team: Set<string>,
): { ok: true; payload: Extract<ProposalInput, { kind: "expense" }>["payload"] } | { ok: false; reason: string } {
  if (!Number.isFinite(e.amount) || e.amount <= 0) return { ok: false, reason: "the amount isn't a positive number" };
  const amountCents = Math.round(e.amount * 100);
  if (amountCents < 1 || amountCents > 100_000_000) return { ok: false, reason: "the amount is out of range" };
  const currency = (e.currency ?? ctx.config.currency).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return { ok: false, reason: `"${e.currency}" isn't a currency code` };
  if (!ctx.config.expenseCategories.includes(e.category)) return { ok: false, reason: `"${e.category}" isn't one of our categories` };
  const paidBy = e.paid_by ?? ctx.authorId;
  if (!team.has(paidBy)) return { ok: false, reason: `<@${paidBy}> isn't a team member` };
  const spentOn = e.spent_on ?? ctx.today;
  if (!isIsoDate(spentOn)) return { ok: false, reason: `"${spentOn}" isn't a real date` };
  return { ok: true, payload: { amountCents, currency, category: e.category, paidBy, note: truncate(e.note.trim() || e.category, 300), spentOn } };
}

// --- Applying -------------------------------------------------------------------------

async function existingCreate(db: D1Database, batchId: string, title: string): Promise<number | null> {
  const row = await db
    .prepare("SELECT id FROM events WHERE batch_id = ? AND entity = 'task' AND action = 'create' AND json_extract(after_json, '$.title') = ? LIMIT 1")
    .bind(batchId, title)
    .first<{ id: number }>();
  return row?.id ?? null;
}

async function existingUpdate(db: D1Database, batchId: string, taskId: number): Promise<number | null> {
  const row = await db
    .prepare("SELECT id FROM events WHERE batch_id = ? AND entity = 'task' AND entity_id = ? AND action = 'update' LIMIT 1")
    .bind(batchId, taskId)
    .first<{ id: number }>();
  return row?.id ?? null;
}

export interface ApplyMeta {
  actor: string;
  source: "checkin" | "notes" | "proposal";
  batchId: string;
  at: string;
}

/** Applies validated task changes. Returns the change-log event IDs, in order. */
export async function applyTaskChanges(db: D1Database, changes: ValidatedChanges, meta: ApplyMeta): Promise<number[]> {
  const eventIds: number[] = [];
  for (const create of changes.creates) {
    const title = truncate(create.title.trim(), MAX_TITLE);
    const found = await existingCreate(db, meta.batchId, title);
    if (found) {
      eventIds.push(found);
      continue;
    }
    const { eventId } = await addTask(db, { ...create, title }, meta);
    eventIds.push(eventId);
  }
  for (const [taskId, patch] of changes.updates) {
    const found = await existingUpdate(db, meta.batchId, taskId);
    if (found) {
      eventIds.push(found);
      continue;
    }
    const current = await getTask(db, taskId);
    if (!current) continue;
    const result = await changeTask(db, current, patch, meta);
    if (result.kind === "updated") eventIds.push(result.eventId);
  }
  return eventIds;
}

/** Validates and applies a whole check-in reading. */
export async function applyCheckinAnalysis(
  analysis: CheckinAnalysis,
  ctx: ValidationContext,
  meta: ApplyMeta & { checkinId: number },
): Promise<{ eventIds: number[]; skipped: Skipped[]; proposalIds: number[] }> {
  const tasks = await validateTaskChanges(analysis.task_changes, ctx);
  const props = await validateProposals(analysis, ctx);
  const eventIds = await applyTaskChanges(ctx.db, tasks, meta);
  const proposals = await createProposals(ctx.db, "checkin", meta.checkinId, props.proposals, meta.at);
  return { eventIds, skipped: [...tasks.skipped, ...props.skipped], proposalIds: proposals.map((p) => p.id) };
}
