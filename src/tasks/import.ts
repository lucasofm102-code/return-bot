/**
 * Parses a pasted task list for /admin import. One task per line, for example:
 *
 *   - Redesign the homepage !high @Sam due:2026-12-20 group:Website
 *   - [ ] Send invoice to Acme due:friday
 *   - [x] Buy domain            (already done)
 *
 * Markers: !high / !medium / !low (or [high]), @name or a Discord mention for the assignee,
 * due:<date> (anything /task accepts), group:<label> (use quotes or underscores for spaces).
 */
import type { Member } from "../db/members";
import { parseDueDate, PRIORITIES, type NewTask, type Priority } from "./model";

export const MAX_IMPORT = 100;

export interface ImportResult {
  tasks: NewTask[];
  warnings: string[];
}

export function parseImport(text: string, members: Member[], today: string): ImportResult {
  const tasks: NewTask[] = [];
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/);

  lines.forEach((raw, index) => {
    let line = raw.trim();
    if (!line) return;
    const lineNo = index + 1;
    line = line.replace(/^(?:[-*•]|\d+[.)])\s+/, "");
    let status: NewTask["status"] = "open";
    const box = /^\[( |x|X)\]\s*/.exec(line);
    if (box) {
      if (box[1]!.toLowerCase() === "x") status = "done";
      line = line.slice(box[0].length);
    }

    let priority: Priority | undefined;
    let assigneeId: string | null = null;
    let dueDate: string | null = null;
    let groupLabel: string | null = null;

    line = line.replace(/(?:^|\s)(?:!|\[)(high|medium|low)\]?(?=\s|$)/i, (_m, p: string) => {
      priority = p.toLowerCase() as Priority;
      return " ";
    });
    line = line.replace(/(?:^|\s)due:("[^"]+"|\S+)/i, (_m, d: string) => {
      const parsed = parseDueDate(d.replace(/"/g, ""), today);
      if (parsed.ok) dueDate = parsed.value;
      else warnings.push(`Line ${lineNo}: ignored due date "${d}".`);
      return " ";
    });
    line = line.replace(/(?:^|\s)group:("[^"]+"|\S+)/i, (_m, g: string) => {
      groupLabel = g.replace(/"/g, "").replace(/_/g, " ");
      return " ";
    });
    line = line.replace(/(?:^|\s)(<@!?(\d{17,20})>|@([\p{L}\p{N}_.-]+))/u, (_m, _all, id?: string, name?: string) => {
      const found = id
        ? members.find((m) => m.userId === id)
        : members.find((m) => m.name.toLowerCase() === name!.toLowerCase() || m.name.toLowerCase().split(/\s+/)[0] === name!.toLowerCase());
      if (found) assigneeId = found.userId;
      else warnings.push(`Line ${lineNo}: "${id ? `<@${id}>` : `@${name}`}" isn't a known team member, left unassigned.`);
      return " ";
    });

    const title = line.replace(/\s+/g, " ").trim();
    if (!title) {
      warnings.push(`Line ${lineNo}: no title, skipped.`);
      return;
    }
    if (tasks.length >= MAX_IMPORT) {
      if (tasks.length === MAX_IMPORT) warnings.push(`Only the first ${MAX_IMPORT} tasks were imported.`);
      return;
    }
    tasks.push({ title, priority: priority ?? "medium", assigneeId, dueDate, groupLabel, status });
  });

  return { tasks, warnings: [...new Set(warnings)] };
}

export const IMPORT_HELP =
  "One task per line. Optional markers: !high / !medium / !low, @name, due:2026-12-20 (or due:friday), group:Website. " +
  "Lines starting with [x] are imported as done.";

export function isPriority(value: string | undefined): value is Priority {
  return value !== undefined && (PRIORITIES as readonly string[]).includes(value);
}
