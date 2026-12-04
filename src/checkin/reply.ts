/** What the bot answers after a check-in, and the DMs to teammates whose tasks changed. */
import type { APIActionRowComponent, APIComponentInMessageActionRow, APIEmbed } from "discord-api-types/v10";
import type { EventRecord } from "../db/changelog";
import { describeEvent } from "../db/describe";
import type { MessageBody } from "../discord/api";
import { ButtonStyle, ComponentType } from "../discord/constants";
import { customId } from "../discord/custom-id";
import { fitLines, LIMITS, truncate } from "../discord/limits";
import { ACCENT_INT, button, buttonRows } from "../discord/responses";
import { describeProposal, proposalButtons, type Proposal } from "../proposals";
import type { CheckinRow } from "./store";

export const SLASH_COMMANDS_HINT = "`/task add`, `/task start`, `/task done`, `/task assign`, `/task block` or `/task edit`";

export const REFUSAL_MESSAGE =
  `⚠️ I couldn't process this update, so nothing was changed. Please make the changes with the slash commands instead: ${SLASH_COMMANDS_HINT}.`;

export const UNREADABLE_MESSAGE =
  `⚠️ I couldn't read this update properly, so nothing was changed. Try again with a shorter update, or use the slash commands: ${SLASH_COMMANDS_HINT}.`;

export const UNAVAILABLE_MESSAGE =
  `⚠️ I couldn't reach the AI service to process this update, so nothing was changed. Your text is saved. Try again later, or use the slash commands: ${SLASH_COMMANDS_HINT}.`;

type Row = APIActionRowComponent<APIComponentInMessageActionRow>;

const PROPOSALS_PER_MESSAGE = LIMITS.rowsPerMessage;

export interface CheckinReply {
  main: MessageBody;
  /** Extra messages for Confirm buttons that don't fit on the main one. */
  extra: MessageBody[];
}

function proposalRow(p: Proposal): Row {
  return { type: ComponentType.ActionRow, components: proposalButtons(p) };
}

export function buildCheckinReply(row: CheckinRow, events: EventRecord[], proposals: Proposal[]): CheckinReply {
  if (row.status === "refused") return { main: { content: REFUSAL_MESSAGE, embeds: [], components: [] }, extra: [] };
  if (row.status !== "applied" || !row.result) return { main: { content: UNREADABLE_MESSAGE, embeds: [], components: [] }, extra: [] };

  const r = row.result;
  const lines: string[] = [`From <@${row.authorId}>`];
  const list = (items: string[]) => items.map((i) => truncate(i, 200)).join(" · ");
  if (r.inProgress.length) lines.push(`**In progress:** ${list(r.inProgress)}`);
  if (r.next.length) lines.push(`**Next:** ${list(r.next)}`);
  if (r.blockers.length) lines.push(`**Blockers:** ${list(r.blockers)}`);

  lines.push("", "**Task changes**");
  if (events.length) lines.push(...events.map((e) => `• ${describeEvent(e)}`));
  else lines.push("No task changes.");
  if (events.length > 25) lines.push(`Use \`/undo\` with the E number to undo changes without a button.`);

  if (r.skipped.length) {
    lines.push("", "**Skipped** (not applied)");
    lines.push(...r.skipped.map((s) => `• ${s.change}: ${s.reason}`));
  }

  const pending = proposals.filter((p) => p.status === "pending");
  if (proposals.length) {
    lines.push("", "**Needs confirming** (nothing is saved until someone presses Confirm)");
    lines.push(...proposals.map((p) => `• ${describeProposal(p)}`));
  }

  const embed: APIEmbed = {
    title: row.kind === "task_update" ? `Update on task #${row.taskId}` : "Check-in",
    description: fitLines(lines, LIMITS.embedDescription, (n) => `…${n} more line(s). See #changelog for every change.`),
    color: ACCENT_INT,
    footer: { text: `Check-in ${row.id}` },
  };

  const undoRows = buttonRows(events.slice(0, 25).map((e) => button(customId("undo", e.id), `Undo E${e.id}`, ButtonStyle.Secondary)));
  const propRows = pending.map(proposalRow);
  if (undoRows.length + propRows.length <= LIMITS.rowsPerMessage) {
    return { main: { content: "", embeds: [embed], components: [...undoRows, ...propRows] }, extra: [] };
  }

  const extra: MessageBody[] = [];
  for (let i = 0; i < pending.length; i += PROPOSALS_PER_MESSAGE) {
    const chunk = pending.slice(i, i + PROPOSALS_PER_MESSAGE);
    extra.push({
      content: truncate(["**Needs confirming**", ...chunk.map((p) => `• ${describeProposal(p)}`)].join("\n"), LIMITS.content),
      components: chunk.map(proposalRow),
    });
  }
  return { main: { content: "", embeds: [embed], components: undoRows }, extra };
}

/** Who should hear about which changes: assignees (old and new) of changed tasks, except the author. */
export function changeNotifications(events: EventRecord[], authorId: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const e of events) {
    if (e.entity !== "task") continue;
    const people = new Set<string>();
    for (const row of [e.before, e.after]) {
      const id = row?.assignee_id;
      if (typeof id === "string" && id && id !== authorId) people.add(id);
    }
    for (const p of people) out.set(p, [...(out.get(p) ?? []), `• ${describeEvent(e)}`]);
  }
  return out;
}

export function notificationMessage(authorId: string, lines: string[], what = "check-in"): string {
  return fitLines([`📝 <@${authorId}>'s ${what} changed your tasks:`, ...lines], LIMITS.content, (n) => `…and ${n} more. See #changelog.`);
}
