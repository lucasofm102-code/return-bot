/**
 * /notes upload, /notes rolling, /admin export, confirming task proposals, and "Add all" on
 * call notes.
 */
import { afterChange } from "../after-change";
import { newBatchId } from "../db/changelog";
import { isTeamMember } from "../db/members";
import { instanceId } from "../deps";
import { ButtonStyle } from "../discord/constants";
import { customId, parseCustomId } from "../discord/custom-id";
import { LIMITS, truncate } from "../discord/limits";
import { followUpInteraction, replyToInteraction } from "../discord/reply";
import { button, ephemeral, updateMessage } from "../discord/responses";
import { exportForDiscord } from "../export";
import { MAX_ROLLING_WEEKS, rollingNotesMarkdown } from "../notes/rolling";
import { insertNote } from "../notes/store";
import { byteLength, detectFormat, MAX_TRANSCRIPT_BYTES, MAX_UPLOAD_BYTES, parseTranscript } from "../notes/transcript";
import {
  claimProposal,
  listProposalsFor,
  markProposalHandled,
  proposalAppliers,
  releaseProposal,
  setProposalEntity,
  type ProposalApplier,
} from "../proposals";
import { addTask } from "../tasks/model";
import { isIsoDate } from "../time";
import { deferWork, type CommandHandler, type ComponentHandler } from "./context";
import { changeMeta } from "./tasks";

/** Uploads come from Discord's CDN; nothing else is downloaded. */
function isDiscordCdn(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "cdn.discordapp.com" || u.hostname === "media.discordapp.net");
  } catch {
    return false;
  }
}

const notesUpload: CommandHandler = async (ctx, options) => {
  const file = options.attachment("file");
  if (!file) return ephemeral("Attach the transcript file.");
  const format = detectFormat(file.filename);
  if (!format) return ephemeral("I can read .txt, .md, .vtt and .srt transcripts.");
  if (file.size > MAX_UPLOAD_BYTES) return ephemeral("That file is too big. The limit is 5 MB.");
  if (!isDiscordCdn(file.url)) return ephemeral("I can only read files uploaded to Discord.");
  return deferWork(ctx, async (ref) => {
    const { deps } = ctx;
    const res = await deps.http(file.url);
    if (!res.ok) throw new Error(`Downloading ${file.filename} failed with status ${res.status}`);
    const transcript = parseTranscript(await res.text(), format);
    if (!transcript.trim()) {
      await replyToInteraction(deps, ref, { content: `**${file.filename}** has no text I can read.` });
      return;
    }
    if (byteLength(transcript) > MAX_TRANSCRIPT_BYTES) {
      await replyToInteraction(deps, ref, { content: `**${file.filename}** is too long, even without timestamps (the limit is 1.5 MB of text). Split it into parts and upload each one.` });
      return;
    }
    // Saved before Claude sees it, so nothing is lost if the Workflow fails.
    const id = await insertNote(deps.db, { filename: file.filename, format, uploadedBy: ctx.user.id, transcript, at: deps.now().toISOString() });
    await deps.jobs.start(instanceId("notes", id), { type: "notes", noteId: id, interaction: ref });
  });
};

const notesRolling: CommandHandler = async (ctx, options) => {
  const weeks = Math.min(Math.max(options.integer("weeks") ?? 4, 1), MAX_ROLLING_WEEKS);
  return deferWork(
    ctx,
    async (ref) => {
      const file = await rollingNotesMarkdown(ctx.deps, weeks);
      await replyToInteraction(ctx.deps, ref, { content: `Call notes from the last ${weeks} week${weeks === 1 ? "" : "s"}: ${file.count} call${file.count === 1 ? "" : "s"}.` }, [
        { name: file.filename, data: file.markdown, contentType: "text/markdown" },
      ]);
    },
    { ephemeral: true },
  );
};

const adminExport: CommandHandler = async (ctx) =>
  deferWork(
    ctx,
    async (ref) => {
      const { messages, tooLarge, tables } = await exportForDiscord(ctx.deps);
      const note = tooLarge.length ? ` Too large to send through Discord: ${tooLarge.join(", ")}.` : "";
      if (messages.length === 0) {
        await replyToInteraction(ctx.deps, ref, { content: `Nothing to export.${note}` });
        return;
      }
      for (const [i, files] of messages.entries()) {
        const content = `Export of ${tables} tables as CSV${messages.length > 1 ? ` (part ${i + 1} of ${messages.length})` : ""}.${i === 0 ? note : ""}`;
        if (i === 0) await replyToInteraction(ctx.deps, ref, { content }, files);
        else await followUpInteraction(ctx.deps, ref, { content }, files);
      }
    },
    { ephemeral: true },
  );

/** Confirm on a task proposal: checks it again, then creates the task (source "proposal"). */
export const taskApplier: ProposalApplier = async (deps, proposal, actor, batchId) => {
  if (proposal.kind !== "task") return { ok: false, message: "this isn't a task" };
  const t = proposal.payload;
  if (t.assigneeId && !(await isTeamMember(deps.db, t.assigneeId))) return { ok: false, message: `<@${t.assigneeId}> isn't a team member.` };
  if (t.dueDate && !isIsoDate(t.dueDate)) return { ok: false, message: "the due date isn't valid." };
  const meta = { ...changeMeta(deps, actor, "proposal"), source: "proposal" as const, ...(batchId ? { batchId } : {}) };
  const { task } = await addTask(deps.db, t, meta);
  return { ok: true, entityId: task.id, batchId: meta.batchId, label: `task #${task.id}` };
};

/** Marks the "Add all" button as used once nothing is left to add. */
function closeAddAll(components: unknown[], noteId: number, label: string): unknown[] {
  return components.map((row) => {
    const r = row as { components?: Array<Record<string, unknown>> };
    if (!Array.isArray(r.components)) return row;
    return {
      ...r,
      components: r.components.map((c) => {
        const id = typeof c.custom_id === "string" ? parseCustomId(c.custom_id) : null;
        return id?.action === "prop" && id.args[0] === "all" && Number(id.args[1]) === noteId
          ? button(customId("prop", "alldone", noteId), label, ButtonStyle.Secondary, true)
          : c;
      }),
    };
  });
}

/** "Add all" ("prop:all:<noteId>"): confirms every pending proposal from one call's notes. */
export const addAllProposals: ComponentHandler = async (ctx, args) => {
  const noteId = Number(args[0]);
  if (!Number.isInteger(noteId)) return ephemeral("That button is broken.");
  const { deps } = ctx;
  const pending = (await listProposalsFor(deps.db, "notes", noteId)).filter((p) => p.status === "pending");
  if (pending.length === 0) return ephemeral("Everything from these notes has already been confirmed or dismissed.");

  const batchId = newBatchId("notes-all");
  const at = deps.now().toISOString();
  const added: string[] = [];
  const failed: string[] = [];
  let components: unknown[] = (ctx.interaction.message.components as unknown[]) ?? [];
  for (const p of pending) {
    const applier = proposalAppliers[p.kind];
    if (!applier) {
      failed.push(`P${p.id}: not available yet`);
      continue;
    }
    if (!(await claimProposal(deps.db, p.id, "confirmed", ctx.user.id, at))) continue;
    let result;
    try {
      result = await applier(deps, p, ctx.user.id, batchId);
    } catch (err) {
      console.error(`Add all: P${p.id} failed`, err);
      await releaseProposal(deps.db, p.id);
      failed.push(`P${p.id}: something went wrong`);
      continue;
    }
    if (!result.ok) {
      await releaseProposal(deps.db, p.id);
      failed.push(`P${p.id}: ${result.message}`);
      continue;
    }
    await setProposalEntity(deps.db, p.id, result.entityId);
    added.push(`P${p.id} → ${result.label}`);
    if (result.after) ctx.waitUntil(result.after().catch((err) => console.error("Follow-up after Add all failed", err)));
    components = markProposalHandled(components, p.id, `✓ P${p.id}: ${result.label}`);
  }
  if (added.length) ctx.waitUntil(afterChange(deps, batchId, `**Add all** from call notes #${noteId} by <@${ctx.user.id}>`));
  if (failed.length === 0) components = closeAddAll(components, noteId, `Added ${added.length}`);
  const content = [added.length ? `✅ Added by <@${ctx.user.id}>: ${added.join(", ")}` : null, failed.length ? `⚠️ Not added: ${failed.join("; ")}` : null]
    .filter(Boolean)
    .join("\n");
  return updateMessage({ content: truncate(content, LIMITS.content), components: components as never });
};

export const notesCommands: Record<string, CommandHandler> = {
  "notes upload": notesUpload,
  "notes rolling": notesRolling,
  "admin export": adminExport,
};
