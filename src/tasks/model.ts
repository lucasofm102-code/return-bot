/** Tasks: reading them, and changing them through the change log. */
import {
  createEntity,
  updateEntity,
  type ChangeMeta,
  type Row,
  type UpdateResult,
} from "../db/changelog";
import { addDays, isIsoDate, weekdayOf } from "../time";
import { truncate } from "../discord/limits";

export const PRIORITIES = ["high", "medium", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const STATUSES = ["open", "in_progress", "blocked", "done"] as const;
export type Status = (typeof STATUSES)[number];

export const PRIORITY_LABEL: Record<Priority, string> = { high: "High", medium: "Medium", low: "Low" };
export const STATUS_LABEL: Record<Status, string> = { open: "Open", in_progress: "In progress", blocked: "Blocked", done: "Done" };

export const MAX_TITLE = 200;
export const MAX_DESCRIPTION = 1500;

export interface Task {
  id: number;
  title: string;
  description: string | null;
  assigneeId: string | null;
  priority: Priority;
  status: Status;
  dueDate: string | null;
  blockedBy: string | null;
  groupLabel: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  version: number;
}

export function rowToTask(row: Record<string, unknown>): Task {
  return {
    id: Number(row.id),
    title: String(row.title),
    description: (row.description as string | null) ?? null,
    assigneeId: (row.assignee_id as string | null) ?? null,
    priority: row.priority as Priority,
    status: row.status as Status,
    dueDate: (row.due_date as string | null) ?? null,
    blockedBy: (row.blocked_by as string | null) ?? null,
    groupLabel: (row.group_label as string | null) ?? null,
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    completedAt: (row.completed_at as string | null) ?? null,
    version: Number(row.version),
  };
}

export async function getTask(db: D1Database, id: number): Promise<Task | null> {
  const row = await db.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first<Record<string, unknown>>();
  return row ? rowToTask(row) : null;
}

export async function getTasks(db: D1Database, ids: number[]): Promise<Map<number, Task>> {
  const out = new Map<number, Task>();
  if (ids.length === 0) return out;
  const unique = [...new Set(ids)];
  const { results } = await db
    .prepare(`SELECT * FROM tasks WHERE id IN (${unique.map(() => "?").join(", ")})`)
    .bind(...unique)
    .all<Record<string, unknown>>();
  for (const r of results) out.set(Number(r.id), rowToTask(r));
  return out;
}

export interface TaskFilter {
  /** "active" means everything not done (the default). */
  status?: Status | "active" | "all";
  assigneeId?: string;
  priority?: Priority;
}

const PRIORITY_ORDER = "CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END";

export async function listTasks(db: D1Database, filter: TaskFilter = {}): Promise<Task[]> {
  const where: string[] = [];
  const params: Array<string | number> = [];
  const status = filter.status ?? "active";
  if (status === "active") where.push("status != 'done'");
  else if (status !== "all") {
    where.push("status = ?");
    params.push(status);
  }
  if (filter.assigneeId) {
    where.push("assignee_id = ?");
    params.push(filter.assigneeId);
  }
  if (filter.priority) {
    where.push("priority = ?");
    params.push(filter.priority);
  }
  const sql = `SELECT * FROM tasks ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY ${PRIORITY_ORDER}, due_date IS NULL, due_date, id`;
  const { results } = await db.prepare(sql).bind(...params).all<Record<string, unknown>>();
  return results.map(rowToTask);
}

export interface NewTask {
  title: string;
  description?: string | null;
  assigneeId?: string | null;
  priority?: Priority;
  dueDate?: string | null;
  groupLabel?: string | null;
  status?: Status;
  blockedBy?: string | null;
}

export async function addTask(db: D1Database, input: NewTask, meta: ChangeMeta): Promise<{ task: Task; eventId: number }> {
  const status = input.status ?? "open";
  const { row, eventId } = await createEntity(
    db,
    "task",
    {
      title: truncate(input.title.trim(), MAX_TITLE),
      description: input.description ? truncate(input.description.trim(), MAX_DESCRIPTION) : null,
      assignee_id: input.assigneeId ?? null,
      priority: input.priority ?? "medium",
      status,
      due_date: input.dueDate ?? null,
      blocked_by: input.blockedBy ?? null,
      group_label: input.groupLabel?.trim() || null,
      created_by: meta.actor,
      created_at: meta.at,
      updated_at: meta.at,
      completed_at: status === "done" ? meta.at : null,
    },
    meta,
  );
  return { task: rowToTask(row), eventId };
}

export interface TaskPatch {
  title?: string;
  description?: string | null;
  assigneeId?: string | null;
  priority?: Priority;
  status?: Status;
  dueDate?: string | null;
  blockedBy?: string | null;
  groupLabel?: string | null;
}

/** Applies a patch through the change log. Status changes keep completed_at and blocked_by consistent. */
export async function changeTask(
  db: D1Database,
  current: Task,
  patch: TaskPatch,
  meta: ChangeMeta,
): Promise<UpdateResult> {
  const values: Record<string, unknown> = { updated_at: meta.at };
  if (patch.title !== undefined) values.title = truncate(patch.title.trim(), MAX_TITLE);
  if (patch.description !== undefined) values.description = patch.description ? truncate(patch.description.trim(), MAX_DESCRIPTION) : null;
  if (patch.assigneeId !== undefined) values.assignee_id = patch.assigneeId;
  if (patch.priority !== undefined) values.priority = patch.priority;
  if (patch.dueDate !== undefined) values.due_date = patch.dueDate;
  if (patch.groupLabel !== undefined) values.group_label = patch.groupLabel?.trim() || null;
  if (patch.blockedBy !== undefined) values.blocked_by = patch.blockedBy;
  if (patch.status !== undefined) {
    values.status = patch.status;
    if (patch.status === "done" && current.status !== "done") values.completed_at = meta.at;
    if (patch.status !== "done") values.completed_at = null;
    if (patch.status !== "blocked" && patch.blockedBy === undefined) values.blocked_by = null;
  }
  return updateEntity(db, "task", current.id, values, meta);
}

/** "#3" or "3" must be an existing task; anything else is a free-text reason. */
export async function normaliseBlockedBy(db: D1Database, text: string, selfId: number): Promise<{ ok: true; value: string } | { ok: false; message: string }> {
  const trimmed = text.trim();
  const ref = /^#?(\d+)$/.exec(trimmed);
  if (!ref) return trimmed ? { ok: true, value: truncate(trimmed, 200) } : { ok: false, message: "Say what the task is blocked by." };
  const id = Number(ref[1]);
  if (id === selfId) return { ok: false, message: "A task can't block itself." };
  if (!(await getTask(db, id))) return { ok: false, message: `There's no task #${id}.` };
  return { ok: true, value: `#${id}` };
}

export function rowAsTask(row: Row | null): Task | null {
  return row ? rowToTask(row) : null;
}

// --- Dates ------------------------------------------------------------------------

const WEEKDAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/**
 * Understands "2026-12-10", "today", "tomorrow", weekday names ("fri", "friday": the next one,
 * today included), "in 3 days", "+3", and "none"/"clear" (no due date).
 */
export function parseDueDate(input: string, today: string): { ok: true; value: string | null } | { ok: false; error: string } {
  const text = input.trim().toLowerCase();
  if (["none", "clear", "no", "-", "remove"].includes(text)) return { ok: true, value: null };
  if (text === "today") return { ok: true, value: today };
  if (text === "tomorrow") return { ok: true, value: addDays(today, 1) };
  if (isIsoDate(text)) return { ok: true, value: text };
  const rel = /^(?:in\s+)?\+?(\d{1,3})\s*(d|day|days)?$/.exec(text);
  if (rel && (text.startsWith("+") || text.startsWith("in") || rel[2])) return { ok: true, value: addDays(today, Number(rel[1])) };
  const weekday = WEEKDAY_NAMES.findIndex((d) => text.startsWith(d));
  if (weekday >= 0 && /^[a-z]+$/.test(text)) {
    const diff = (weekday - weekdayOf(today) + 7) % 7;
    return { ok: true, value: addDays(today, diff) };
  }
  return { ok: false, error: `I couldn't read the date "${input}". Use YYYY-MM-DD, today, tomorrow, a weekday, or "in 3 days".` };
}

/** "Fri 5 Dec" style label for a YYYY-MM-DD date. */
export function shortDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(y!, m! - 1, d!));
  return date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

/** One line for the board and lists: `#id title · @assignee · due`. */
export function taskLine(task: Task, today: string): string {
  const marker = task.status === "in_progress" ? "▶️ " : task.status === "blocked" ? "⛔ " : task.status === "done" ? "✅ " : "";
  const group = task.groupLabel ? `[${truncate(task.groupLabel, 20)}] ` : "";
  const who = task.assigneeId ? `<@${task.assigneeId}>` : "unassigned";
  let due = "no due date";
  if (task.dueDate) {
    const overdue = task.status !== "done" && task.dueDate < today;
    due = `${overdue ? "**overdue** " : "due "}${shortDate(task.dueDate)}`;
  }
  const blocked = task.status === "blocked" && task.blockedBy ? ` · blocked by ${truncate(task.blockedBy, 40)}` : "";
  return `${marker}#${task.id} ${group}${truncate(task.title, 90)} · ${who} · ${due}${blocked}`;
}
