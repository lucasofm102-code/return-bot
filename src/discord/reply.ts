import type { Deps } from "../deps";
import type { InteractionRef } from "../workflows/types";
import type { FileAttachment, MessageBody } from "./api";

async function fallback(deps: Deps, ref: InteractionRef, body: MessageBody, files?: FileAttachment[]): Promise<void> {
  if (!ref.ephemeral && ref.channelId) {
    await deps.discord.sendMessage(ref.channelId, body, files);
  } else {
    await deps.discord.sendDm(ref.userId, body, files);
  }
}

/**
 * Edits the deferred reply of an interaction. Interaction tokens expire after 15 minutes;
 * if the edit fails we post in the same channel instead (or DM the person, for private replies).
 */
export async function replyToInteraction(deps: Deps, ref: InteractionRef, body: MessageBody, files?: FileAttachment[]): Promise<void> {
  try {
    await deps.discord.editOriginal(ref.token, body, files);
    return;
  } catch (err) {
    console.warn("Editing the original reply failed; falling back", err);
  }
  await fallback(deps, ref, body, files);
}

/**
 * Sends an extra message after the reply (a follow-up through the interaction webhook). Falls
 * back to the channel, or a DM for private replies, once the token has expired.
 */
export async function followUpInteraction(deps: Deps, ref: InteractionRef, body: MessageBody, files?: FileAttachment[]): Promise<void> {
  try {
    await deps.discord.followup(ref.token, ref.ephemeral ? { ...body, flags: 64 } : body, files);
    return;
  } catch (err) {
    console.warn("Follow-up message failed; falling back", err);
  }
  await fallback(deps, ref, body, files);
}
