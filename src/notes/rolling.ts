/** /notes rolling <weeks>: every call's notes from the last N weeks, as one Markdown file. */
import type { Deps } from "../deps";
import { listMembers, memberName } from "../db/members";
import { getProposals, describeProposal } from "../proposals";
import { localDate } from "../time";
import { listNotesSince } from "./store";

export const MAX_ROLLING_WEEKS = 12;

/** Mentions don't render in a file; show names instead. */
function plainMentions(text: string, names: (id: string) => string): string {
  return text.replace(/<@!?(\d{17,20})>/g, (_m, id: string) => `@${names(id)}`);
}

export async function rollingNotesMarkdown(deps: Deps, weeks: number): Promise<{ filename: string; markdown: string; count: number }> {
  const now = deps.now();
  const since = new Date(now.getTime() - weeks * 7 * 86_400_000);
  const [notes, members] = await Promise.all([listNotesSince(deps.db, since.toISOString()), listMembers(deps.db)]);
  const names = (id: string) => memberName(members, id);
  const tz = deps.config.timezone;
  const out: string[] = [
    `# Call notes: the last ${weeks} week${weeks === 1 ? "" : "s"}`,
    "",
    `${localDate(since, tz)} to ${localDate(now, tz)} · ${notes.length} call${notes.length === 1 ? "" : "s"}`,
  ];
  if (notes.length === 0) out.push("", "No call notes in this period.");

  for (const note of notes) {
    const s = note.summary!;
    out.push("", `## ${s.title}`, "", `${localDate(new Date(note.createdAt), tz)} · ${note.filename} · uploaded by ${names(note.uploadedBy)}`, "", s.summary.trim());
    if (s.topics.length) {
      out.push("", "### Business points");
      for (const t of s.topics) out.push("", `**${t.topic}**`, "", ...t.points.map((p) => `- ${p}`));
    }
    if (s.openQuestions.length) out.push("", "### Open questions", "", ...s.openQuestions.map((q) => `- ${q}`));
    const proposals = await getProposals(deps.db, s.proposalIds);
    if (proposals.length) {
      out.push("", "### Proposals", "");
      for (const p of proposals) {
        const state = p.status === "confirmed" ? `confirmed${p.entityId ? ` as ${p.kind} #${p.entityId}` : ""}` : p.status;
        out.push(`- [${state}] ${plainMentions(describeProposal(p), names)}`);
      }
    }
  }
  return {
    filename: `call-notes-last-${weeks}-week${weeks === 1 ? "" : "s"}-${localDate(now, tz)}.md`,
    markdown: `${out.join("\n")}\n`,
    count: notes.length,
  };
}
