/** /expense add | list | delete | summary, and confirming expense proposals. */
import type { APIEmbed } from "discord-api-types/v10";
import { afterChange } from "../after-change";
import type { Deps } from "../deps";
import { formatMoney } from "../db/describe";
import { isTeamMember, listMembers, memberName } from "../db/members";
import { getChannelId } from "../db/settings";
import { fitLines, LIMITS } from "../discord/limits";
import { ACCENT_INT, ephemeral } from "../discord/responses";
import {
  addExpense,
  expenseLine,
  getExpense,
  listExpenses,
  monthLabel,
  parseCurrency,
  parseMonth,
  parseSpentOn,
  removeExpense,
  toCents,
  type Expense,
} from "../money/expenses";
import { settleUp } from "../money/settle";
import type { ProposalApplier } from "../proposals";
import { isIsoDate, localDate } from "../time";
import type { CommandHandler } from "./context";
import { changeMeta, changeReply, teamUserOption } from "./tasks";

const today = (deps: Deps) => localDate(deps.now(), deps.config.timezone);

/** Posts a line in #expenses (if set up). */
export async function postToExpenses(deps: Deps, content: string): Promise<void> {
  const channelId = await getChannelId(deps.db, "expenses");
  if (channelId) await deps.discord.sendMessage(channelId, { content }).catch((err) => console.warn("Could not post in #expenses", err));
}

const expenseAdd: CommandHandler = async (ctx, options) => {
  const { deps } = ctx;
  const amountCents = toCents(options.number("amount") ?? NaN);
  if (amountCents === null) return ephemeral("The amount must be between 0.01 and 1,000,000.");
  const category = options.string("category") ?? "";
  if (!deps.config.expenseCategories.includes(category)) {
    return ephemeral(`Pick one of the categories: ${deps.config.expenseCategories.join(", ")}.`);
  }
  const currency = parseCurrency(options.string("currency"), deps.config.currency);
  if (!currency) return ephemeral("The currency must be a three-letter code like EUR or USD.");
  const date = parseSpentOn(options.string("date"), today(deps));
  if (!date.ok) return ephemeral(date.error);
  const payer = await teamUserOption(ctx, options, "paid_by");
  if (!payer.ok) return ephemeral(payer.message);

  const meta = changeMeta(deps, ctx.user.id, "expense");
  const { expense, eventId } = await addExpense(
    deps.db,
    { amountCents, currency, category, paidBy: payer.id ?? ctx.user.id, note: options.string("note")?.trim() || null, spentOn: date.value },
    meta,
  );
  ctx.waitUntil(afterChange(deps, meta.batchId));
  ctx.waitUntil(postToExpenses(deps, `💸 **Expense** ${expenseLine(expense)} · added by <@${ctx.user.id}>`));
  return changeReply([`Logged expense ${expenseLine(expense)}`], [eventId]);
};

function listEmbed(title: string, expenses: Expense[]): APIEmbed {
  const totals = new Map<string, number>();
  for (const e of expenses) totals.set(e.currency, (totals.get(e.currency) ?? 0) + e.amountCents);
  const totalText = [...totals.entries()].map(([cur, cents]) => formatMoney(cents, cur)).join(" + ") || "nothing";
  return {
    title: `${title} (${expenses.length})`,
    description: expenses.length
      ? fitLines(expenses.map(expenseLine), LIMITS.embedDescription - 100, (n) => `…and ${n} more. Use /admin export for everything.`)
      : "No expenses.",
    color: ACCENT_INT,
    footer: { text: `Total: ${totalText}` },
  };
}

const expenseList: CommandHandler = async (ctx, options) => {
  const month = parseMonth(options.string("month"), today(ctx.deps));
  if (!month.ok) return ephemeral(month.error);
  const expenses = await listExpenses(ctx.deps.db, month.value);
  return ephemeral("", { embeds: [listEmbed(`Expenses · ${monthLabel(month.value)}`, expenses)] });
};

const expenseDelete: CommandHandler = async (ctx, options) => {
  const id = options.integer("id");
  if (id === undefined) return ephemeral("Please give the expense number.");
  const expense = await getExpense(ctx.deps.db, id);
  if (!expense) return ephemeral(`There's no expense #${id}.`);
  const meta = changeMeta(ctx.deps, ctx.user.id, "expense");
  const result = await removeExpense(ctx.deps.db, id, meta);
  if (result.kind === "not_found") return ephemeral(`There's no expense #${id}.`);
  ctx.waitUntil(afterChange(ctx.deps, meta.batchId));
  ctx.waitUntil(postToExpenses(ctx.deps, `🗑️ Expense #${id} deleted by <@${ctx.user.id}> (${formatMoney(expense.amountCents, expense.currency)}, ${expense.category})`));
  return changeReply([`Deleted expense ${expenseLine(expense)}`], [result.eventId]);
};

/** Totals by category and payer, and who owes whom under EXPENSE_SPLIT. */
export async function expenseSummary(deps: Deps, month: string | "all"): Promise<APIEmbed> {
  const [expenses, members] = await Promise.all([listExpenses(deps.db, month), listMembers(deps.db)]);
  const lines: string[] = [];
  if (expenses.length === 0) {
    return { title: `Expense summary · ${monthLabel(month)}`, description: "No expenses.", color: ACCENT_INT };
  }
  const sum = (key: (e: Expense) => string) => {
    const totals = new Map<string, number>();
    for (const e of expenses) totals.set(`${key(e)}\u0000${e.currency}`, (totals.get(`${key(e)}\u0000${e.currency}`) ?? 0) + e.amountCents);
    return [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([k, cents]) => {
      const [name, cur] = k.split("\u0000");
      return { name: name!, text: formatMoney(cents, cur!) };
    });
  };
  lines.push("**By category**", ...sum((e) => e.category).map((x) => `• ${x.name}: ${x.text}`));
  lines.push("", "**By who paid**", ...sum((e) => e.paidBy).map((x) => `• <@${x.name}>: ${x.text}`));

  const people = members.slice(0, 2).map((m) => m.userId);
  const [a, b] = deps.config.expenseSplit;
  lines.push("", `**Settle up** (split ${a}/${b}${people.length ? `: ${people.map((p, i) => `${memberName(members, p)} ${deps.config.expenseSplit[i]}`).join(", ")}` : ""})`);
  if (people.length < 2) {
    lines.push("Settling up needs both team members to have used the bot at least once.");
  } else {
    for (const s of settleUp(
      expenses.map((e) => ({ paidBy: e.paidBy, currency: e.currency, cents: e.amountCents })),
      people,
      deps.config.expenseSplit,
    )) {
      if (s.transfers.length === 0) lines.push(`• ${s.currency}: all square (${formatMoney(s.total, s.currency)} in total).`);
      for (const t of s.transfers) lines.push(`• <@${t.from}> owes <@${t.to}> **${formatMoney(t.cents, s.currency)}**`);
    }
  }
  return {
    title: `Expense summary · ${monthLabel(month)}`,
    description: fitLines(lines, LIMITS.embedDescription, (n) => `…${n} more line(s)`),
    color: ACCENT_INT,
  };
}

const expenseSummaryCommand: CommandHandler = async (ctx, options) => {
  const month = parseMonth(options.string("month"), today(ctx.deps));
  if (!month.ok) return ephemeral(month.error);
  return ephemeral("", { embeds: [await expenseSummary(ctx.deps, month.value)] });
};

/** Confirm on an expense proposal: checks it again, then logs the expense (source "proposal"). */
export const expenseApplier: ProposalApplier = async (deps, proposal, actor, batchId) => {
  if (proposal.kind !== "expense") return { ok: false, message: "this isn't an expense" };
  const e = proposal.payload;
  if (!deps.config.expenseCategories.includes(e.category)) return { ok: false, message: `"${e.category}" is no longer one of our categories.` };
  if (!(await isTeamMember(deps.db, e.paidBy))) return { ok: false, message: `<@${e.paidBy}> isn't a team member.` };
  if (!isIsoDate(e.spentOn) || !(e.amountCents > 0)) return { ok: false, message: "the amount or date isn't valid." };
  const meta = { ...changeMeta(deps, actor, "proposal"), source: "proposal" as const, ...(batchId ? { batchId } : {}) };
  const { expense } = await addExpense(deps.db, { ...e, note: e.note || null }, meta);
  return {
    ok: true,
    entityId: expense.id,
    batchId: meta.batchId,
    label: `expense #${expense.id}`,
    after: () => postToExpenses(deps, `💸 **Expense** ${expenseLine(expense)} · confirmed by <@${actor}>`),
  };
};

export const expenseCommands: Record<string, CommandHandler> = {
  "expense add": expenseAdd,
  "expense list": expenseList,
  "expense delete": expenseDelete,
  "expense summary": expenseSummaryCommand,
};
