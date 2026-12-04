/**
 * /checkin, the Check in button on the morning post, the check-in form, and /task update.
 * Each saves the text to D1 first, answers Discord with a deferred response, and starts a
 * Workflow instance that calls Claude and edits the reply when done.
 */
import type { APIInteractionResponse } from "discord-api-types/v10";
import { insertCheckin, type CheckinKind } from "../checkin/store";
import { instanceId } from "../deps";
import { customId } from "../discord/custom-id";
import { LIMITS } from "../discord/limits";
import { ephemeral, modalValue, textModal } from "../discord/responses";
import { getTask } from "../tasks/model";
import { deferWork, type CommandHandler, type ComponentHandler, type HandlerContext, type ModalHandler } from "./context";

export const CHECKIN_MODAL = "checkin";
export const CHECKIN_INPUT = "update";

export function checkinModal(): APIInteractionResponse {
  return textModal({
    customId: customId(CHECKIN_MODAL),
    title: "Check in",
    label: "What did you do? What's next? Anything blocking?",
    description: "I'll update the tasks; you can undo any change.",
    inputId: CHECKIN_INPUT,
    placeholder: "Finished the logo (#3). Starting the pitch deck today, due Friday. Paid 12 EUR for fonts.",
    maxLength: LIMITS.modalText,
  });
}

/** Saves the text, then starts the Workflow. The reply arrives by editing @original. */
export function startCheckin(
  ctx: HandlerContext,
  text: string,
  opts: { kind: CheckinKind; taskId?: number; ephemeral?: boolean },
): APIInteractionResponse {
  const trimmed = text.trim().slice(0, LIMITS.modalText);
  if (!trimmed) return ephemeral("The update is empty.");
  return deferWork(
    ctx,
    async (ref) => {
      const id = await insertCheckin(ctx.deps.db, {
        authorId: ctx.user.id,
        kind: opts.kind,
        taskId: opts.taskId ?? null,
        text: trimmed,
        at: ctx.deps.now().toISOString(),
      });
      await ctx.deps.jobs.start(instanceId("checkin", id), { type: "checkin", checkinId: id, interaction: ref });
    },
    { ephemeral: opts.ephemeral },
  );
}

const checkinCommand: CommandHandler = async (ctx, options) => {
  const text = options.string("text");
  if (text === undefined) return checkinModal();
  return startCheckin(ctx, text, { kind: "checkin" });
};

const checkinButton: ComponentHandler = async () => checkinModal();

const checkinForm: ModalHandler = async (ctx) => startCheckin(ctx, modalValue(ctx.interaction.data, CHECKIN_INPUT) ?? "", { kind: "checkin" });

const taskUpdate: CommandHandler = async (ctx, options) => {
  const id = options.integer("id");
  if (id === undefined) return ephemeral("Please give a task ID.");
  if (!(await getTask(ctx.deps.db, id))) return ephemeral(`There's no task #${id}.`);
  return startCheckin(ctx, options.string("text") ?? "", { kind: "task_update", taskId: id, ephemeral: true });
};

export const checkinCommands: Record<string, CommandHandler> = {
  checkin: checkinCommand,
  "task update": taskUpdate,
};

export const checkinComponents: Record<string, ComponentHandler> = {
  "checkin-open": checkinButton,
};

export const checkinModals: Record<string, ModalHandler> = {
  [CHECKIN_MODAL]: checkinForm,
};
