import type { APIChatInputApplicationCommandInteraction, APIInteraction, APIInteractionResponse } from "discord-api-types/v10";
import { InteractionResponseType, InteractionType, ApplicationCommandType } from "./discord/constants";
import { checkAccess } from "./access";
import type { Deps } from "./deps";
import { upsertMember } from "./db/members";
import { parseCustomId } from "./discord/custom-id";
import { ephemeral } from "./discord/responses";
import { commandKey, type HandlerContext } from "./handlers/context";
import { commandHandlers, componentHandlers, modalHandlers } from "./handlers/registry";

/** Routes an authenticated (signature-checked) interaction to its handler. */
export async function handleInteraction(
  interaction: APIInteraction,
  deps: Deps,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<APIInteractionResponse> {
  if (interaction.type === InteractionType.Ping) return { type: InteractionResponseType.Pong };

  const access = checkAccess(interaction, deps.config);
  if (!access.ok) {
    if (interaction.type === InteractionType.ApplicationCommandAutocomplete) {
      return { type: InteractionResponseType.ApplicationCommandAutocompleteResult, data: { choices: [] } };
    }
    return ephemeral(access.message);
  }
  await upsertMember(deps.db, { userId: access.user.id, name: access.user.name }, deps.now());

  const base: HandlerContext = { deps, interaction, user: access.user, waitUntil };
  try {
    switch (interaction.type) {
      case InteractionType.ApplicationCommand: {
        if (interaction.data.type !== ApplicationCommandType.ChatInput) return ephemeral("That command type isn't supported.");
        const typed = interaction as APIChatInputApplicationCommandInteraction;
        const { key, options } = commandKey(typed);
        const handler = commandHandlers[key];
        if (!handler) return ephemeral(`\`/${key}\` isn't available yet.`);
        return await handler({ ...base, interaction: typed }, options);
      }
      case InteractionType.MessageComponent: {
        const { action, args } = parseCustomId(interaction.data.custom_id);
        const handler = componentHandlers[action];
        if (!handler) return ephemeral("This button isn't available yet. The slash commands still work.");
        return await handler({ ...base, interaction }, args);
      }
      case InteractionType.ModalSubmit: {
        const { action, args } = parseCustomId(interaction.data.custom_id);
        const handler = modalHandlers[action];
        if (!handler) return ephemeral("This form isn't available yet.");
        return await handler({ ...base, interaction }, args);
      }
      case InteractionType.ApplicationCommandAutocomplete:
        return { type: InteractionResponseType.ApplicationCommandAutocompleteResult, data: { choices: [] } };
    }
  } catch (err) {
    console.error("Interaction handler failed", err);
    return ephemeral("Sorry, something went wrong. Nothing was changed unless the change log says so.");
  }
  return ephemeral("Unsupported interaction.");
}
