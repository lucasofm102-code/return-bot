/** The checkins table: every check-in and /task update, saved before Claude sees it. */

export type CheckinKind = "checkin" | "task_update";
export type CheckinStatus = "pending" | "applied" | "refused" | "failed";

export interface Skipped {
  /** What Claude suggested, e.g. "done #99". */
  change: string;
  reason: string;
}

export interface CheckinResult {
  inProgress: string[];
  next: string[];
  blockers: string[];
  eventIds: number[];
  skipped: Skipped[];
  proposalIds: number[];
  /** Set when Claude refused or the reply couldn't be used. */
  failure?: { reason: string; detail?: string };
}

export interface CheckinRow {
  id: number;
  authorId: string;
  kind: CheckinKind;
  taskId: number | null;
  text: string;
  status: CheckinStatus;
  result: CheckinResult | null;
  createdAt: string;
  processedAt: string | null;
}

function rowToCheckin(r: Record<string, unknown>): CheckinRow {
  return {
    id: Number(r.id),
    authorId: String(r.author_id),
    kind: r.kind as CheckinKind,
    taskId: r.task_id === null || r.task_id === undefined ? null : Number(r.task_id),
    text: String(r.text),
    status: r.status as CheckinStatus,
    result: r.result_json ? (JSON.parse(String(r.result_json)) as CheckinResult) : null,
    createdAt: String(r.created_at),
    processedAt: (r.processed_at as string | null) ?? null,
  };
}

export async function insertCheckin(
  db: D1Database,
  input: { authorId: string; kind: CheckinKind; taskId: number | null; text: string; at: string },
): Promise<number> {
  const row = await db
    .prepare("INSERT INTO checkins (author_id, kind, task_id, text, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?) RETURNING id")
    .bind(input.authorId, input.kind, input.taskId, input.text, input.at)
    .first<{ id: number }>();
  if (!row) throw new Error("Saving the check-in failed");
  return row.id;
}

export async function getCheckin(db: D1Database, id: number): Promise<CheckinRow | null> {
  const row = await db.prepare("SELECT * FROM checkins WHERE id = ?").bind(id).first<Record<string, unknown>>();
  return row ? rowToCheckin(row) : null;
}

/** Records the outcome once. Returns false if the check-in was already processed. */
export async function finishCheckin(db: D1Database, id: number, status: Exclude<CheckinStatus, "pending">, result: CheckinResult, at: string): Promise<boolean> {
  const res = await db
    .prepare("UPDATE checkins SET status = ?, result_json = ?, processed_at = ? WHERE id = ? AND status = 'pending'")
    .bind(status, JSON.stringify(result), at, id)
    .run();
  return res.meta.changes === 1;
}

export async function listCheckinsBetween(db: D1Database, fromIso: string, toIso: string): Promise<CheckinRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM checkins WHERE created_at >= ? AND created_at < ? ORDER BY id")
    .bind(fromIso, toIso)
    .all<Record<string, unknown>>();
  return results.map(rowToCheckin);
}
