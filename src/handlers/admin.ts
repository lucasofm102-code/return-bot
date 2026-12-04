/** /admin import (pasted task list) and /admin run <job>. */
import { afterChange } from "../after-change";
import { listMembers } from "../db/members";
import { newBatchId } from "../db/changelog";
import { describeEvent } from "../db/describe";
import { listBatchEvents } from "../db/changelog";
import { customId } from "../discord/custom-id";
import { chunkLines, LIMITS, truncate } from "../discord/limits";
import { replyToInteraction } from "../discord/reply";
import { ephemeral, modalValue, textModal } from "../discord/responses";
import { runJobNow } from "../scheduler/dispatcher";
import { localDate } from "../time";
import { addTask } from "../tasks/model";
import { IMPORT_HELP, parseImport } from "../tasks/import";
import { deferWork, type CommandHandler, type ModalHandler } from "./context";

const importCommand: CommandHandler = async () =>
  textModal({
    customId: customId("admin-import"),
    title: "Import tasks",
    label: "Paste your task list",
    description: "One per line. Markers: !high @name due:friday group:Web",
    inputId: "tasks",
    placeholder: "- Redesign homepage !high @Sam due:2026-12-20 group:Website",
  });

const importModal: ModalHandler = async (ctx) => {
  const text = modalValue(ctx.interaction.data, "tasks") ?? "";
  return deferWork(
    ctx,
    async (ref) => {
      const deps = ctx.deps;
      const parsed = parseImport(text, await listMembers(deps.db), localDate(deps.now(), deps.config.timezone));
      if (parsed.tasks.length === 0) {
        await replyToInteraction(deps, ref, { content: truncate(`No tasks found.\n${IMPORT_HELP}\n${parsed.warnings.join("\n")}`, LIMITS.content) });
        return;
      }
      const batchId = newBatchId("import");
      const at = deps.now().toISOString();
      for (const task of parsed.tasks) {
        await addTask(deps.db, task, { actor: ctx.user.id, source: "import", batchId, at });
      }
      await afterChange(deps, batchId, `**Import** by <@${ctx.user.id}>: ${parsed.tasks.length} task(s)`);
      const lines = [
        `Imported ${parsed.tasks.length} task(s):`,
        ...(await listBatchEvents(deps.db, batchId)).map((e) => `• ${describeEvent(e)}`),
        ...(parsed.warnings.length ? ["", "Notes:", ...parsed.warnings] : []),
      ];
      await replyToInteraction(deps, ref, { content: chunkLines(lines, LIMITS.content)[0] ?? "Imported." });
    },
    { ephemeral: true },
  );
};

const runCommand: CommandHandler = async (ctx, options) => {
  const job = options.string("job") ?? "";
  return deferWork(
    ctx,
    async (ref) => {
      const ok = await runJobNow(ctx.deps, job);
      await replyToInteraction(ctx.deps, ref, {
        content: ok ? `Started the **${job}** job.` : `The **${job}** job isn't available yet.`,
      });
    },
    { ephemeral: true },
  );
};

export const adminCommands: Record<string, CommandHandler> = {
  "admin import": importCommand,
  "admin run": runCommand,
};

export const adminModals: Record<string, ModalHandler> = {
  "admin-import": importModal,
};

