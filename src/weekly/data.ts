/** The facts behind the weekly report: the seven local days before the report day. */
import type { Deps } from "../deps";
import { listMembers, type Member } from "../db/members";
import { rowToTask, listTasks, type Task } from "../tasks/model";
import { addDays, localDate, zonedTimeToUtc } from "../time";

export interface DecisionLine {
  id: number;
  text: string;
  status: string;
  createdBy: string;
}

export interface SpendingLine {
  currency: string;
  category: string;
  cents: number;
}

export interface NoteLine {
  id: number;
  date: string;
  title: string;
  summary: string;
}

export interface WeeklyData {
  /** The report day (YYYY-MM-DD, local). The week is the seven days before it. */
  date: string;
  from: string;
  /** Last day of the week (inclusive). */
  to: string;
  members: Member[];
  done: Task[];
  added: Task[];
  overdue: Task[];
  blocked: Task[];
  open: Task[];
  decisions: DecisionLine[];
  spending: SpendingLine[];
  notes: NoteLine[];
}

export async function gatherWeekly(deps: Deps, date: string): Promise<WeeklyData> {
  const tz = deps.config.timezone;
  const from = addDays(date, -7);
  const fromIso = zonedTimeToUtc(from, "00:00", tz).toISOString();
  const toIso = zonedTimeToUtc(date, "00:00", tz).toISOString();
  const tasksIn = async (column: "completed_at" | "created_at", extra = "") => {
    const { results } = await deps.db
      .prepare(`SELECT * FROM tasks WHERE ${column} >= ? AND ${column} < ? ${extra} ORDER BY ${column}, id`)
      .bind(fromIso, toIso)
      .all<Record<string, unknown>>();
    return results.map(rowToTask);
  };
  const [members, done, added, open, decisions, spending, notes] = await Promise.all([
    listMembers(deps.db),
    tasksIn("completed_at", "AND status = 'done'"),
    tasksIn("created_at"),
    listTasks(deps.db, { status: "active" }),
    deps.db
      .prepare("SELECT id, text, status, created_by FROM decisions WHERE created_at >= ? AND created_at < ? ORDER BY id")
      .bind(fromIso, toIso)
      .all<{ id: number; text: string; status: string; created_by: string }>(),
    deps.db
      .prepare(
        "SELECT currency, category, SUM(amount_cents) AS cents FROM expenses WHERE spent_on >= ? AND spent_on < ? GROUP BY currency, category ORDER BY currency, cents DESC",
      )
      .bind(from, date)
      .all<{ currency: string; category: string; cents: number }>(),
    deps.db
      .prepare("SELECT id, created_at, summary_json FROM notes WHERE status = 'done' AND created_at >= ? AND created_at < ? ORDER BY id")
      .bind(fromIso, toIso)
      .all<{ id: number; created_at: string; summary_json: string | null }>(),
  ]);
  return {
    date,
    from,
    to: addDays(date, -1),
    members,
    done,
    added,
    overdue: open.filter((t) => t.dueDate !== null && t.dueDate < date),
    blocked: open.filter((t) => t.status === "blocked"),
    open,
    decisions: decisions.results.map((d) => ({ id: d.id, text: d.text, status: d.status, createdBy: d.created_by })),
    spending: spending.results.map((s) => ({ currency: s.currency, category: s.category, cents: Number(s.cents) })),
    notes: notes.results.map((n) => {
      const summary = n.summary_json ? (JSON.parse(n.summary_json) as { title?: string; summary?: string }) : {};
      return { id: n.id, date: localDate(new Date(n.created_at), tz), title: summary.title ?? "Call", summary: (summary.summary ?? "").slice(0, 1500) };
    }),
  };
}

/** Total spend per currency, e.g. [["EUR", 12345]]. */
export function spendingTotals(lines: SpendingLine[]): Array<[string, number]> {
  const totals = new Map<string, number>();
  for (const l of lines) totals.set(l.currency, (totals.get(l.currency) ?? 0) + l.cents);
  return [...totals.entries()];
}
