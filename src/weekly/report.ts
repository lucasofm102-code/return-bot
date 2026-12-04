/**
 * The weekly report message: Claude's sections (or a plain version from the data if Claude
 * refuses or fails) plus the four charts. Discord allows 6,000 characters across all embeds
 * of one message, so each section is capped.
 */
import type { APIEmbed } from "discord-api-types/v10";
import { CHART_KINDS, CHART_TITLES, chartUrlFor } from "../charts-data";
import type { ClaudeResult } from "../claude/client";
import { weeklyUserPrompt, WEEKLY_SYSTEM } from "../claude/prompts";
import { weeklySchema, type WeeklyAnalysis } from "../claude/schemas";
import type { Deps } from "../deps";
import { formatMoney } from "../db/describe";
import type { MessageBody } from "../discord/api";
import { fitLines, truncate } from "../discord/limits";
import { ACCENT_INT } from "../discord/responses";
import { shortDate, taskLine, type Task } from "../tasks/model";
import { spendingTotals, type WeeklyData } from "./data";

export const SECTION_CHARS = 550;
const SUMMARY_CHARS = 900;

export function weeklyRequest(data: WeeklyData) {
  return {
    purpose: "weekly_report",
    system: WEEKLY_SYSTEM,
    user: weeklyUserPrompt(data),
    schema: weeklySchema,
    effort: "medium" as const,
  };
}

function plainList(tasks: Task[], today: string, empty: string): string {
  if (tasks.length === 0) return empty;
  return fitLines(
    tasks.map((t) => `• ${taskLine(t, today)}`),
    SECTION_CHARS,
    (n) => `…and ${n} more`,
  );
}

/** The report written from the data alone, used when Claude's version isn't available. */
export function plainSections(data: WeeklyData): WeeklyAnalysis {
  const totals = spendingTotals(data.spending);
  return {
    summary: `${data.done.length} task(s) finished, ${data.added.length} added, ${data.overdue.length} overdue, ${data.open.length} open in total.`,
    done: plainList(data.done, data.date, "Nothing finished this week."),
    added: plainList(data.added, data.date, "No new tasks."),
    overdue: plainList(data.overdue, data.date, "Nothing overdue."),
    blockers: plainList(data.blocked, data.date, "Nothing blocked."),
    decisions: data.decisions.length
      ? fitLines(
          data.decisions.map((d) => `• #${d.id} ${d.status === "revoked" ? "(revoked) " : ""}${truncate(d.text, 150)}`),
          SECTION_CHARS,
          (n) => `…and ${n} more`,
        )
      : "No decisions recorded.",
    spending: totals.length
      ? fitLines(
          data.spending.map((s) => `• ${s.category}: ${formatMoney(s.cents, s.currency)}`),
          SECTION_CHARS,
          (n) => `…and ${n} more`,
        )
      : "No spending recorded.",
    notes: data.notes.length
      ? fitLines(
          data.notes.map((n) => `• ${shortDate(n.date)}: ${truncate(n.title, 80)}`),
          SECTION_CHARS,
          (n) => `…and ${n} more`,
        )
      : "No call notes this week.",
  };
}

export interface ReportContent {
  source: "claude" | "plain";
  claudeFailure?: string;
  sections: WeeklyAnalysis;
}

export function reportContent(data: WeeklyData, answer: ClaudeResult<WeeklyAnalysis> | null): ReportContent {
  if (answer?.ok) return { source: "claude", sections: answer.data };
  return { source: "plain", claudeFailure: answer ? answer.reason : "unavailable", sections: plainSections(data) };
}

export function reportEmbed(data: WeeklyData, content: ReportContent): APIEmbed {
  const s = content.sections;
  const totals = spendingTotals(data.spending)
    .map(([currency, cents]) => formatMoney(cents, currency))
    .join(" + ");
  const field = (name: string, value: string) => ({ name, value: truncate(value.trim() || "—", SECTION_CHARS), inline: false });
  return {
    title: `Weekly report · ${shortDate(data.from)} – ${shortDate(data.to)}`,
    description: truncate(s.summary.trim(), SUMMARY_CHARS),
    color: ACCENT_INT,
    fields: [
      field(`✅ Done (${data.done.length})`, s.done),
      field(`🆕 Added (${data.added.length})`, s.added),
      field(`⏰ Overdue (${data.overdue.length})`, s.overdue),
      field(`⛔ Blockers (${data.blocked.length})`, s.blockers),
      field(`🧭 Decisions (${data.decisions.length})`, s.decisions),
      field(`💸 Spending${totals ? ` (${totals})` : ""}`, s.spending),
      field(`📝 Call notes (${data.notes.length})`, s.notes),
    ],
  };
}

export async function buildReportMessage(deps: Deps, data: WeeklyData, content: ReportContent): Promise<MessageBody> {
  const charts: APIEmbed[] = [];
  for (const kind of CHART_KINDS) {
    charts.push({ title: CHART_TITLES[kind], image: { url: await chartUrlFor(deps, kind) }, color: ACCENT_INT });
  }
  return { content: "", embeds: [reportEmbed(data, content), ...charts] };
}

/** Characters Discord counts towards its 6,000 limit for the embeds of one message. */
export function embedCharacters(embeds: APIEmbed[]): number {
  return embeds.reduce(
    (sum, e) =>
      sum +
      (e.title?.length ?? 0) +
      (e.description?.length ?? 0) +
      (e.footer?.text.length ?? 0) +
      (e.author?.name.length ?? 0) +
      (e.fields ?? []).reduce((n, f) => n + f.name.length + f.value.length, 0),
    0,
  );
}
