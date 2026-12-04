/** Shared expenses, stored in cents. Every change goes through the change log. */
import { createEntity, deleteEntity, type ChangeMeta, type DeleteResult } from "../db/changelog";
import { formatMoney } from "../db/describe";
import { truncate } from "../discord/limits";
import { shortDate } from "../tasks/model";
import { addDays, isIsoDate } from "../time";

export const MAX_AMOUNT_CENTS = 100_000_000; // 1,000,000.00
export const MAX_NOTE = 300;

export interface Expense {
  id: number;
  amountCents: number;
  currency: string;
  category: string;
  paidBy: string;
  note: string | null;
  spentOn: string;
  createdBy: string;
  createdAt: string;
  version: number;
}

export function rowToExpense(r: Record<string, unknown>): Expense {
  return {
    id: Number(r.id),
    amountCents: Number(r.amount_cents),
    currency: String(r.currency),
    category: String(r.category),
    paidBy: String(r.paid_by),
    note: (r.note as string | null) ?? null,
    spentOn: String(r.spent_on),
    createdBy: String(r.created_by),
    createdAt: String(r.created_at),
    version: Number(r.version),
  };
}

export async function getExpense(db: D1Database, id: number): Promise<Expense | null> {
  const row = await db.prepare("SELECT * FROM expenses WHERE id = ?").bind(id).first<Record<string, unknown>>();
  return row ? rowToExpense(row) : null;
}

/** Expenses in a month ("2026-12"), or all of them. Oldest first. */
export async function listExpenses(db: D1Database, month: string | "all"): Promise<Expense[]> {
  const { results } =
    month === "all"
      ? await db.prepare("SELECT * FROM expenses ORDER BY spent_on, id").all<Record<string, unknown>>()
      : await db.prepare("SELECT * FROM expenses WHERE spent_on LIKE ? ORDER BY spent_on, id").bind(`${month}-%`).all<Record<string, unknown>>();
  return results.map(rowToExpense);
}

export interface NewExpense {
  amountCents: number;
  currency: string;
  category: string;
  paidBy: string;
  note: string | null;
  spentOn: string;
}

export async function addExpense(db: D1Database, input: NewExpense, meta: ChangeMeta): Promise<{ expense: Expense; eventId: number }> {
  const { row, eventId } = await createEntity(
    db,
    "expense",
    {
      amount_cents: input.amountCents,
      currency: input.currency,
      category: input.category,
      paid_by: input.paidBy,
      note: input.note ? truncate(input.note.trim(), MAX_NOTE) : null,
      spent_on: input.spentOn,
      created_by: meta.actor,
      created_at: meta.at,
    },
    meta,
  );
  return { expense: rowToExpense(row), eventId };
}

export function removeExpense(db: D1Database, id: number, meta: ChangeMeta): Promise<DeleteResult> {
  return deleteEntity(db, "expense", id, meta);
}

/** "#4 · 12.50 EUR · Software · paid by @Alex · Thu 3 Dec · “Fonts”" */
export function expenseLine(e: Expense): string {
  return `#${e.id} · ${formatMoney(e.amountCents, e.currency)} · ${e.category} · paid by <@${e.paidBy}> · ${shortDate(e.spentOn)}${e.note ? ` · “${truncate(e.note, 80)}”` : ""}`;
}

// --- Input parsing -----------------------------------------------------------------------

export function toCents(amount: number): number | null {
  if (!Number.isFinite(amount)) return null;
  const cents = Math.round(amount * 100);
  return cents >= 1 && cents <= MAX_AMOUNT_CENTS ? cents : null;
}

export function parseCurrency(input: string | undefined, fallback: string): string | null {
  const code = (input ?? fallback).trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/** "2026-12-03", "today" or "yesterday"; not in the future. */
export function parseSpentOn(input: string | undefined, today: string): { ok: true; value: string } | { ok: false; error: string } {
  const text = (input ?? "today").trim().toLowerCase();
  const value = text === "today" ? today : text === "yesterday" ? addDays(today, -1) : text;
  if (!isIsoDate(value)) return { ok: false, error: `I couldn't read the date "${input}". Use YYYY-MM-DD, today or yesterday.` };
  if (value > today) return { ok: false, error: "The date can't be in the future." };
  return { ok: true, value };
}

/** "2026-12", "this", "last" or "all" (default: this month). */
export function parseMonth(input: string | undefined, today: string): { ok: true; value: string | "all" } | { ok: false; error: string } {
  const text = (input ?? "this").trim().toLowerCase();
  if (text === "all") return { ok: true, value: "all" };
  if (text === "this" || text === "") return { ok: true, value: today.slice(0, 7) };
  if (text === "last") {
    const [y, m] = today.split("-").map(Number);
    const d = new Date(Date.UTC(y!, m! - 2, 1));
    return { ok: true, value: d.toISOString().slice(0, 7) };
  }
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(text)) return { ok: true, value: text };
  return { ok: false, error: `I couldn't read the month "${input}". Use 2026-12, this, last or all.` };
}

export function monthLabel(month: string | "all"): string {
  if (month === "all") return "all time";
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}
