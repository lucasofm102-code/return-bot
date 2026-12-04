/**
 * The Workflow job for an uploaded transcript:
 *   1. ask Claude for notes (effort medium),
 *   2. check the proposals against the database and save everything in `notes`,
 *   3. post the notes in #notes (or as the reply, before /setup) with Confirm and Add all.
 */
import type { ClaudeResult } from "../claude/client";
import { notesUserPrompt, NOTES_SYSTEM } from "../claude/prompts";
import { notesSchema, type NotesAnalysis } from "../claude/schemas";
import type { Deps } from "../deps";
import { listMembers } from "../db/members";
import { getChannelId } from "../db/settings";
import { followUpInteraction, replyToInteraction } from "../discord/reply";
import { getProposals } from "../proposals";
import { listTasks } from "../tasks/model";
import { localDate } from "../time";
import type { JobHandler } from "../workflows/runtime";
import type { InteractionRef } from "../workflows/types";
import { saveNotesProposals } from "./apply";
import { buildNotesMessages, NOTES_REFUSED, NOTES_UNREADABLE } from "./post";
import { finishNote, getNote, type NoteRow, type NoteSummary } from "./store";

export interface NotesJobParams {
  noteId: number;
  interaction: InteractionRef;
}

/** Notes can be long; this stays under the SDK's limit for non-streaming requests. */
const NOTES_MAX_TOKENS = 20000;

const emptySummary = (): NoteSummary => ({ title: "Call", summary: "", topics: [], openQuestions: [], proposalIds: [], skipped: [] });

async function askClaude(deps: Deps, note: NoteRow): Promise<ClaudeResult<NotesAnalysis>> {
  const [members, tasks] = await Promise.all([listMembers(deps.db), listTasks(deps.db, { status: "active" })]);
  return deps.claude.structured({
    purpose: "notes",
    system: NOTES_SYSTEM,
    user: notesUserPrompt({
      date: localDate(new Date(note.createdAt), deps.config.timezone),
      filename: note.filename,
      currency: deps.config.currency,
      members,
      tasks,
      transcript: note.transcript,
    }),
    schema: notesSchema(deps.config.expenseCategories),
    effort: "medium",
    maxTokens: NOTES_MAX_TOKENS,
  });
}

async function saveOutcome(deps: Deps, note: NoteRow, answer: ClaudeResult<NotesAnalysis>): Promise<void> {
  const at = deps.now().toISOString();
  if (!answer.ok) {
    await finishNote(deps.db, note.id, answer.reason === "refusal" ? "refused" : "failed", { ...emptySummary(), failure: { reason: answer.reason, detail: answer.detail } }, at);
    return;
  }
  const a = answer.data;
  const saved = await saveNotesProposals(
    a,
    {
      db: deps.db,
      authorId: note.uploadedBy,
      today: localDate(new Date(note.createdAt), deps.config.timezone),
      members: await listMembers(deps.db),
      config: deps.config,
    },
    note.id,
    at,
  );
  await finishNote(
    deps.db,
    note.id,
    "done",
    {
      title: a.title.trim() || note.filename,
      summary: a.summary,
      topics: a.topics.filter((t) => t.points.length),
      openQuestions: a.open_questions,
      ...saved,
    },
    at,
  );
}

export const notesJob: JobHandler<{ type: "notes" } & NotesJobParams> = {
  async run(params, { deps, step }) {
    const note = await getNote(deps.db, params.noteId);
    if (!note) {
      console.warn(`Notes ${params.noteId} not found`);
      return;
    }
    if (note.status === "pending") {
      const answer = await step.do("ask Claude", () => askClaude(deps, note));
      await step.do("save the notes", () => saveOutcome(deps, note, answer));
    }

    await step.do("post the notes", async () => {
      const done = (await getNote(deps.db, params.noteId))!;
      if (done.status !== "done" || !done.summary) {
        const content = done.status === "refused" ? NOTES_REFUSED(done.id) : NOTES_UNREADABLE(done.id);
        await replyToInteraction(deps, params.interaction, { content });
        return;
      }
      const messages = buildNotesMessages(done, await getProposals(deps.db, done.summary.proposalIds));
      const channelId = await getChannelId(deps.db, "notes");
      if (channelId) {
        for (const body of messages) await deps.discord.sendMessage(channelId, body);
        await replyToInteraction(deps, params.interaction, { content: `📝 Notes for **${done.filename}** are in <#${channelId}>.` });
      } else {
        await replyToInteraction(deps, params.interaction, messages[0]!);
        for (const body of messages.slice(1)) await followUpInteraction(deps, params.interaction, body);
      }
    });
  },

  async onFailure(params, { deps }) {
    const marked = await finishNote(deps.db, params.noteId, "failed", { ...emptySummary(), failure: { reason: "unavailable" } }, deps.now().toISOString());
    if (marked) await replyToInteraction(deps, params.interaction, { content: NOTES_UNREADABLE(params.noteId) });
  },
};
