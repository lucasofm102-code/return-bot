/** The notes message in #notes: summary, topics, open questions, and proposals to confirm. */
import type { APIActionRowComponent, APIComponentInMessageActionRow, APIEmbed } from "discord-api-types/v10";
import type { MessageBody } from "../discord/api";
import { ButtonStyle, ComponentType } from "../discord/constants";
import { customId } from "../discord/custom-id";
import { fitLines, LIMITS, truncate } from "../discord/limits";
import { ACCENT_INT, button } from "../discord/responses";
import { describeProposal, proposalButtons, type Proposal } from "../proposals";
import type { NoteRow } from "./store";

/** Proposal rows per message; the fifth row holds "Add all". */
export const PROPOSALS_PER_MESSAGE = LIMITS.rowsPerMessage - 1;

export const NOTES_REFUSED = (id: number) =>
  `⚠️ I couldn't process this transcript, so no notes were made. The transcript is saved (notes #${id}). You can still add tasks and decisions with \`/task add\` and \`/decide\`.`;
export const NOTES_UNREADABLE = (id: number) =>
  `⚠️ I couldn't turn this transcript into notes. The transcript is saved (notes #${id}). Try uploading it again later, or add tasks and decisions with \`/task add\` and \`/decide\`.`;

type Row = APIActionRowComponent<APIComponentInMessageActionRow>;

function proposalRows(chunk: Proposal[], noteId: number, total: number): Row[] {
  const rows: Row[] = chunk.map((p) => ({ type: ComponentType.ActionRow, components: proposalButtons(p) }));
  if (total > 1) {
    rows.push({ type: ComponentType.ActionRow, components: [button(customId("prop", "all", noteId), `Add all (${total})`, ButtonStyle.Primary)] });
  }
  return rows;
}

export function buildNotesMessages(note: NoteRow, proposals: Proposal[]): MessageBody[] {
  const s = note.summary!;
  const lines: string[] = [`Uploaded by <@${note.uploadedBy}>`, "", truncate(s.summary.trim(), 1200)];
  for (const t of s.topics) {
    lines.push("", `**${truncate(t.topic, 100)}**`, ...t.points.map((p) => `• ${truncate(p, 300)}`));
  }
  if (s.openQuestions.length) lines.push("", "**Open questions**", ...s.openQuestions.map((q) => `• ${truncate(q, 300)}`));
  const pending = proposals.filter((p) => p.status === "pending");
  if (proposals.length) {
    lines.push("", "**Proposed** (nothing is saved until someone presses Confirm or Add all)", ...proposals.map((p) => `• ${describeProposal(p)}`));
  }
  if (s.skipped.length) lines.push("", "**Skipped** (failed the checks)", ...s.skipped.map((x) => `• ${x.change}: ${x.reason}`));

  const embed: APIEmbed = {
    title: truncate(`📝 ${s.title}`, LIMITS.embedTitle),
    description: fitLines(lines, LIMITS.embedDescription, (n) => `…${n} more line(s). Use /notes rolling for the full notes.`),
    color: ACCENT_INT,
    footer: { text: truncate(`Notes #${note.id} · ${note.filename}`, 200) },
  };

  const messages: MessageBody[] = [];
  const first = pending.slice(0, PROPOSALS_PER_MESSAGE);
  messages.push({ content: "", embeds: [embed], components: proposalRows(first, note.id, pending.length) });
  for (let i = PROPOSALS_PER_MESSAGE; i < pending.length; i += PROPOSALS_PER_MESSAGE) {
    const chunk = pending.slice(i, i + PROPOSALS_PER_MESSAGE);
    messages.push({
      content: truncate(["**More proposals**", ...chunk.map((p) => `• ${describeProposal(p)}`)].join("\n"), LIMITS.content),
      components: proposalRows(chunk, note.id, pending.length),
    });
  }
  return messages;
}
