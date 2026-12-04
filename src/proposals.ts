/**
 * Proposals: decisions, expenses and tasks that Claude found in a check-in or call notes.
 * Nothing is saved from them until a team member presses Confirm. Each proposal has its own
 * Confirm and Dismiss buttons (custom_id "prop:ok:<id>" / "prop:no:<id>").
 *
 * Confirming hands the proposal to the applier registered for its kind (decisions and expenses
 * in the expenses and decisions feature, tasks in the call notes feature).
 */
import type { APIButtonComponent } from "discord-api-types/v10";
import type { Deps } from "./deps";
import { formatMoney } from "./db/describe";
import { ButtonStyle } from "./discord/constants";
import { customId, parseCustomId } from "./discord/custom-id";
import { truncate } from "./discord/limits";
import { button } from "./discord/responses";
import { shortDate, type Priority } from "./tasks/model";

export type ProposalKind = "decision" | "expense" | "task";
export type ProposalSource = "checkin" | "notes";

export interface DecisionPayload {
  text: string;
  taskId: number | null;
}
export interface ExpensePayload {
  amountCents: number;
  currency: string;
  category: string;
  paidBy: string;
  note: string;
  spentOn: string;
}
export interface TaskPayload {
  title: string;
  description: string | null;
  assigneeId: string | null;
  priority: Priority;
  dueDate: string | null;
  groupLabel: string | null;
}

export type ProposalInput =
  | { kind: "decision"; payload: DecisionPayload }
  | { kind: "expense"; payload: ExpensePayload }
  | { kind: "task"; payload: TaskPayload };

export type Proposal = ProposalInput & {
  id: number;
  source: ProposalSource;
  sourceId: number;
  status: "pending" | "confirmed" | "dismissed";
  entityId: number | null;
  createdAt: string;
  resolvedBy: string | null;
  resolvedAt: string | null;
};

function rowToProposal(r: Record<string, unknown>): Proposal {
  return {
    id: Number(r.id),
    kind: r.kind,
    payload: JSON.parse(String(r.payload_json)),
    source: r.source,
    sourceId: Number(r.source_id),
    status: r.status,
    entityId: r.entity_id === null || r.entity_id === undefined ? null : Number(r.entity_id),
    createdAt: String(r.created_at),
    resolvedBy: (r.resolved_by as string | null) ?? null,
    resolvedAt: (r.resolved_at as string | null) ?? null,
  } as Proposal;
}

export async function getProposal(db: D1Database, id: number): Promise<Proposal | null> {
  const row = await db.prepare("SELECT * FROM proposals WHERE id = ?").bind(id).first<Record<string, unknown>>();
  return row ? rowToProposal(row) : null;
}

export async function listProposalsFor(db: D1Database, source: ProposalSource, sourceId: number): Promise<Proposal[]> {
  const { results } = await db
    .prepare("SELECT * FROM proposals WHERE source = ? AND source_id = ? ORDER BY id")
    .bind(source, sourceId)
    .all<Record<string, unknown>>();
  return results.map(rowToProposal);
}

export async function getProposals(db: D1Database, ids: number[]): Promise<Proposal[]> {
  if (ids.length === 0) return [];
  const { results } = await db
    .prepare(`SELECT * FROM proposals WHERE id IN (${ids.map(() => "?").join(", ")}) ORDER BY id`)
    .bind(...ids)
    .all<Record<string, unknown>>();
  return results.map(rowToProposal);
}

/**
 * Saves the proposals for one check-in or transcript, all in one batch. Safe to call again
 * (a retried Workflow step): if proposals already exist for this source, those are returned.
 */
export async function createProposals(
  db: D1Database,
  source: ProposalSource,
  sourceId: number,
  items: ProposalInput[],
  at: string,
): Promise<Proposal[]> {
  const existing = await listProposalsFor(db, source, sourceId);
  if (existing.length > 0 || items.length === 0) return existing;
  await db.batch(
    items.map((item) =>
      db
        .prepare("INSERT INTO proposals (kind, source, source_id, payload_json, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)")
        .bind(item.kind, source, sourceId, JSON.stringify(item.payload), at),
    ),
  );
  return listProposalsFor(db, source, sourceId);
}

/** Marks a pending proposal as confirmed or dismissed. False if someone already did. */
export async function claimProposal(db: D1Database, id: number, status: "confirmed" | "dismissed", by: string, at: string): Promise<boolean> {
  const res = await db
    .prepare("UPDATE proposals SET status = ?, resolved_by = ?, resolved_at = ? WHERE id = ? AND status = 'pending'")
    .bind(status, by, at, id)
    .run();
  return res.meta.changes === 1;
}

/** Puts a proposal back to pending (confirming it failed). */
export async function releaseProposal(db: D1Database, id: number): Promise<void> {
  await db.prepare("UPDATE proposals SET status = 'pending', resolved_by = NULL, resolved_at = NULL WHERE id = ?").bind(id).run();
}

export async function setProposalEntity(db: D1Database, id: number, entityId: number): Promise<void> {
  await db.prepare("UPDATE proposals SET entity_id = ? WHERE id = ?").bind(entityId, id).run();
}

/** One line for a proposal, e.g. "P4 · Expense: 12.50 EUR · Software · paid by @Alex · “Fonts”". */
export function describeProposal(p: ProposalInput & { id: number }): string {
  switch (p.kind) {
    case "decision":
      return `P${p.id} · Decision: “${truncate(p.payload.text, 200)}”${p.payload.taskId ? ` (task #${p.payload.taskId})` : ""}`;
    case "expense": {
      const e = p.payload;
      return `P${p.id} · Expense: ${formatMoney(e.amountCents, e.currency)} · ${e.category} · paid by <@${e.paidBy}> · ${shortDate(e.spentOn)} · “${truncate(e.note, 100)}”`;
    }
    case "task": {
      const t = p.payload;
      const parts = [`${t.priority} priority`, t.assigneeId ? `<@${t.assigneeId}>` : "unassigned"];
      if (t.dueDate) parts.push(`due ${shortDate(t.dueDate)}`);
      if (t.groupLabel) parts.push(`[${truncate(t.groupLabel, 20)}]`);
      return `P${p.id} · Task: “${truncate(t.title, 120)}” · ${parts.join(" · ")}`;
    }
  }
}

export function proposalButtons(p: { id: number }): APIButtonComponent[] {
  return [
    button(customId("prop", "ok", p.id), `Confirm P${p.id}`, ButtonStyle.Success),
    button(customId("prop", "no", p.id), `Dismiss P${p.id}`, ButtonStyle.Secondary),
  ];
}

/**
 * Rewrites a message's buttons after a proposal was handled: its Confirm/Dismiss pair becomes
 * one disabled button saying what happened. Other buttons (Undo, other proposals) stay.
 */
export function markProposalHandled(components: unknown, proposalId: number, label: string): unknown[] {
  if (!Array.isArray(components)) return [];
  const rows: unknown[] = [];
  for (const row of components as Array<{ type: number; components?: Array<Record<string, unknown>> }>) {
    if (!Array.isArray(row.components)) {
      rows.push(row);
      continue;
    }
    let replaced = false;
    const kept: Array<Record<string, unknown>> = [];
    for (const c of row.components) {
      const id = typeof c.custom_id === "string" ? parseCustomId(c.custom_id) : null;
      const isThis = id?.action === "prop" && (id.args[0] === "ok" || id.args[0] === "no") && Number(id.args[1]) === proposalId;
      if (!isThis) {
        kept.push(c);
      } else if (!replaced) {
        kept.push({ ...button(customId("prop", "done", proposalId), label, ButtonStyle.Secondary, true) });
        replaced = true;
      }
    }
    if (kept.length) rows.push({ ...row, components: kept });
  }
  return rows;
}

// --- Confirming ------------------------------------------------------------------

export type ApplyResult =
  | { ok: true; entityId: number; batchId: string; label: string; after?: () => Promise<void> }
  | { ok: false; message: string };

/**
 * Creates the real entry for a confirmed proposal, through the change log. `batchId` groups
 * several confirmations into one change-log action ("Add all").
 */
export type ProposalApplier = (deps: Deps, proposal: Proposal, actor: string, batchId?: string) => Promise<ApplyResult>;

/** Filled in by the features that own each kind. */
export const proposalAppliers: Partial<Record<ProposalKind, ProposalApplier>> = {};

export const KIND_LABEL: Record<ProposalKind, string> = { decision: "decision", expense: "expense", task: "task" };
