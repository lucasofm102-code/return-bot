/** Gathers the numbers behind the four charts (used by /graph and the weekly report). */
import {
  openByPersonChart,
  openByPriorityChart,
  openedVsClosedChart,
  spendingByCategoryChart,
  type ChartPoint,
  type WeekPoint,
} from "./charts";
import type { Deps } from "./deps";
import { listMembers, memberName } from "./db/members";
import { listTasks } from "./tasks/model";
import { addDays, localDate, weekdayOf, zonedTimeToUtc } from "./time";

export const CHART_KINDS = ["open_by_person", "open_by_priority", "opened_closed", "spending"] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

export const CHART_TITLES: Record<ChartKind, string> = {
  open_by_person: "Open tasks by person",
  open_by_priority: "Open tasks by priority",
  opened_closed: "Opened vs closed (8 weeks)",
  spending: "Spending by category (this month)",
};

export async function openByPersonData(deps: Deps): Promise<ChartPoint[]> {
  const [tasks, members] = await Promise.all([listTasks(deps.db, { status: "active" }), listMembers(deps.db)]);
  const counts = new Map<string, number>();
  for (const m of members) counts.set(m.name, 0);
  for (const t of tasks) {
    const name = t.assigneeId ? memberName(members, t.assigneeId) : "Unassigned";
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, value]) => ({ label, value }));
}

export async function openByPriorityData(deps: Deps): Promise<{ high: number; medium: number; low: number }> {
  const tasks = await listTasks(deps.db, { status: "active" });
  return {
    high: tasks.filter((t) => t.priority === "high").length,
    medium: tasks.filter((t) => t.priority === "medium").length,
    low: tasks.filter((t) => t.priority === "low").length,
  };
}

/** Monday of the week containing `date` (YYYY-MM-DD). */
export function weekStart(date: string): string {
  return addDays(date, -((weekdayOf(date) + 6) % 7));
}

function dayMonth(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

export async function openedClosedData(deps: Deps, weeks = 8): Promise<WeekPoint[]> {
  const tz = deps.config.timezone;
  const thisWeek = weekStart(localDate(deps.now(), tz));
  const starts = Array.from({ length: weeks }, (_, i) => addDays(thisWeek, -7 * (weeks - 1 - i)));
  const since = zonedTimeToUtc(starts[0]!, "00:00", tz).toISOString();
  const { results } = await deps.db
    .prepare("SELECT created_at, completed_at FROM tasks WHERE created_at >= ? OR completed_at >= ?")
    .bind(since, since)
    .all<{ created_at: string; completed_at: string | null }>();
  const points = starts.map((s) => ({ label: dayMonth(s), opened: 0, closed: 0 }));
  const bucket = (iso: string) => starts.indexOf(weekStart(localDate(new Date(iso), tz)));
  for (const r of results) {
    const o = bucket(r.created_at);
    if (o >= 0) points[o]!.opened++;
    if (r.completed_at) {
      const c = bucket(r.completed_at);
      if (c >= 0) points[c]!.closed++;
    }
  }
  return points;
}

export async function spendingData(deps: Deps, monthPrefix: string): Promise<ChartPoint[]> {
  const { results } = await deps.db
    .prepare(
      "SELECT category, SUM(amount_cents) AS cents FROM expenses WHERE spent_on LIKE ? AND currency = ? GROUP BY category ORDER BY cents DESC",
    )
    .bind(`${monthPrefix}%`, deps.config.currency)
    .all<{ category: string; cents: number }>();
  return results.map((r) => ({ label: r.category, value: r.cents / 100 }));
}

export async function chartUrlFor(deps: Deps, kind: ChartKind): Promise<string> {
  switch (kind) {
    case "open_by_person":
      return openByPersonChart(await openByPersonData(deps));
    case "open_by_priority":
      return openByPriorityChart(await openByPriorityData(deps));
    case "opened_closed":
      return openedVsClosedChart(await openedClosedData(deps));
    case "spending": {
      const month = localDate(deps.now(), deps.config.timezone).slice(0, 7);
      return spendingByCategoryChart(await spendingData(deps, month), deps.config.currency, "this month");
    }
  }
}
