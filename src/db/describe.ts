/**
 * Turns change-log events into short human-readable lines for #changelog, /history and
 * check-in replies.
 */
import { truncate } from "../discord/limits";
import type { EventRecord, Row, SqlValue } from "./changelog";

const FIELD_LABELS: Record<string, string> = {
  title: "title",
  description: "description",
  assignee_id: "assignee",
  priority: "priority",
  status: "status",
  due_date: "due",
  blocked_by: "blocked by",
  group_label: "group",
  amount_cents: "amount",
  currency: "currency",
  category: "category",
  paid_by: "paid by",
  note: "note",
  spent_on: "date",
  text: "text",
  task_id: "task",
  revoked_reason: "revoked because",
};

/** Columns that are bookkeeping, not worth showing in a diff. */
const HIDDEN = new Set(["version", "created_at", "updated_at", "completed_at", "created_by", "revoked_by", "revoked_at", "id"]);

const STATUS_LABELS: Record<string, string> = { open: "open", in_progress: "in progress", blocked: "blocked", done: "done" };

export function formatMoney(cents: number, currency: string): string {
  const amount = (cents / 100).toFixed(2);
  return `${amount} ${currency}`;
}

function formatValue(field: string, value: SqlValue, row: Row | null): string {
  if (value === null || value === "") return "none";
  switch (field) {
    case "assignee_id":
    case "paid_by":
      return `<@${value}>`;
    case "status":
      return STATUS_LABELS[String(value)] ?? String(value);
    case "amount_cents":
      return formatMoney(Number(value), String(row?.currency ?? ""));
    case "task_id":
      return `#${value}`;
    case "description":
    case "note":
    case "text":
    case "revoked_reason":
      return `“${truncate(String(value), 60)}”`;
    default:
      return truncate(String(value), 80);
  }
}

export function entityLabel(entity: string, row: Row | null, id: number): string {
  switch (entity) {
    case "task":
      return `task #${id}${row?.title ? ` “${truncate(String(row.title), 60)}”` : ""}`;
    case "expense":
      return `expense #${id}${row ? ` (${formatMoney(Number(row.amount_cents), String(row.currency))}, ${row.category})` : ""}`;
    case "decision":
      return `decision #${id}${row?.text ? ` “${truncate(String(row.text), 60)}”` : ""}`;
    default:
      return `${entity} #${id}`;
  }
}

/** The fields that differ between two rows, as "field: old → new" strings. */
export function diffFields(before: Row | null, after: Row | null): string[] {
  if (!before || !after) return [];
  const out: string[] = [];
  for (const key of Object.keys(after)) {
    if (HIDDEN.has(key)) continue;
    if (before[key] === after[key]) continue;
    const label = FIELD_LABELS[key] ?? key;
    out.push(`${label}: ${formatValue(key, before[key] ?? null, before)} → ${formatValue(key, after[key] ?? null, after)}`);
  }
  return out;
}

function createdDetails(row: Row): string {
  const parts: string[] = [];
  for (const key of ["priority", "assignee_id", "due_date", "group_label", "paid_by", "spent_on", "task_id"]) {
    if (key in row && row[key] !== null && row[key] !== "") {
      parts.push(`${FIELD_LABELS[key] ?? key} ${formatValue(key, row[key] ?? null, row)}`);
    }
  }
  return parts.length ? ` (${parts.join(", ")})` : "";
}

/** One line describing an event, e.g. "E12 · task #3 “Logo”: status open → done". */
export function describeEvent(event: EventRecord): string {
  const row = event.after ?? event.before;
  const label = entityLabel(event.entity, row, event.entityId);
  const prefix = event.undoOf ? `E${event.id} · undid E${event.undoOf} · ` : `E${event.id} · `;
  switch (event.action) {
    case "create":
      return `${prefix}${event.undoOf ? "restored" : "created"} ${label}${event.after ? createdDetails(event.after) : ""}`;
    case "delete":
      return `${prefix}${event.undoOf ? "removed" : "deleted"} ${label}`;
    case "update": {
      const diffs = diffFields(event.before, event.after);
      return `${prefix}${label}: ${diffs.length ? diffs.join("; ") : "no visible change"}`;
    }
  }
}

const SOURCE_LABELS: Record<string, string> = {
  command: "command",
  checkin: "check-in",
  vote: "priority vote",
  notes: "call notes",
  import: "import",
  proposal: "confirmed proposal",
  undo: "undo",
  system: "bot",
};

export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}
