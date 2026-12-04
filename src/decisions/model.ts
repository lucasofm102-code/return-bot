/** Decisions. Revoking keeps the decision on record, marked revoked with the reason. */
import { createEntity, updateEntity, type ChangeMeta, type UpdateResult } from "../db/changelog";
import { truncate } from "../discord/limits";

export const MAX_DECISION = 1000;

export interface Decision {
  id: number;
  text: string;
  taskId: number | null;
  status: "active" | "revoked";
  revokedReason: string | null;
  revokedBy: string | null;
  revokedAt: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

export function rowToDecision(r: Record<string, unknown>): Decision {
  return {
    id: Number(r.id),
    text: String(r.text),
    taskId: r.task_id === null || r.task_id === undefined ? null : Number(r.task_id),
    status: r.status as Decision["status"],
    revokedReason: (r.revoked_reason as string | null) ?? null,
    revokedBy: (r.revoked_by as string | null) ?? null,
    revokedAt: (r.revoked_at as string | null) ?? null,
    createdBy: String(r.created_by),
    createdAt: String(r.created_at),
    version: Number(r.version),
  };
}

export async function getDecision(db: D1Database, id: number): Promise<Decision | null> {
  const row = await db.prepare("SELECT * FROM decisions WHERE id = ?").bind(id).first<Record<string, unknown>>();
  return row ? rowToDecision(row) : null;
}

export async function addDecision(
  db: D1Database,
  input: { text: string; taskId: number | null },
  meta: ChangeMeta,
): Promise<{ decision: Decision; eventId: number }> {
  const { row, eventId } = await createEntity(
    db,
    "decision",
    { text: truncate(input.text.trim(), MAX_DECISION), task_id: input.taskId, status: "active", created_by: meta.actor, created_at: meta.at },
    meta,
  );
  return { decision: rowToDecision(row), eventId };
}

export function revokeDecision(db: D1Database, decision: Decision, reason: string, meta: ChangeMeta): Promise<UpdateResult> {
  return updateEntity(
    db,
    "decision",
    decision.id,
    { status: "revoked", revoked_reason: truncate(reason.trim(), 500), revoked_by: meta.actor, revoked_at: meta.at },
    meta,
    ["revoked_at", "revoked_by"],
  );
}

/** Newest first. `search` matches words anywhere in the text (case-insensitive). */
export async function searchDecisions(
  db: D1Database,
  opts: { search?: string; limit: number; includeRevoked: boolean },
): Promise<Decision[]> {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (!opts.includeRevoked) where.push("status = 'active'");
  for (const word of (opts.search ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 5)) {
    where.push("text LIKE ? ESCAPE '\\'");
    params.push(`%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  }
  const { results } = await db
    .prepare(`SELECT * FROM decisions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`)
    .bind(...params, opts.limit)
    .all<Record<string, unknown>>();
  return results.map(rowToDecision);
}

export function decisionLine(d: Decision): string {
  const date = d.createdAt.slice(0, 10);
  const base = `#${d.id} · ${date} · ${truncate(d.text, 200)}${d.taskId ? ` (task #${d.taskId})` : ""} · <@${d.createdBy}>`;
  return d.status === "revoked" ? `~~${base}~~ · revoked: ${truncate(d.revokedReason ?? "", 100)}` : base;
}
