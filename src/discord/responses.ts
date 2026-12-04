import type {
  AllowedMentionsTypes,
  APIActionRowComponent,
  APIAllowedMentions,
  APIButtonComponent,
  APIComponentInMessageActionRow,
  APIEmbed,
  APIInteractionResponse,
  APIInteractionResponseCallbackData,
  APIMessageTopLevelComponent,
  APIModalSubmission,
} from "discord-api-types/v10";
import { ButtonStyle, ComponentType, InteractionResponseType, MessageFlags, TextInputStyle } from "./constants";
import { LIMITS, truncate } from "./limits";

/** Agency colours, used for embeds and charts. */
export const COLORS = {
  background: "#0E0E10",
  text: "#F3EDE6",
  accent: "#C98B8B",
} as const;
export const ACCENT_INT = 0xc98b8b;

/** Mentions inside bot messages never ping anyone unless a caller opts in. */
export const NO_PINGS: APIAllowedMentions = Object.freeze({ parse: [] as AllowedMentionsTypes[] });

export interface MessageOptions {
  ephemeral?: boolean;
  embeds?: APIEmbed[];
  components?: APIMessageTopLevelComponent[];
}

export function messageData(content: string, opts: MessageOptions = {}): APIInteractionResponseCallbackData {
  return {
    content: truncate(content, LIMITS.content),
    embeds: opts.embeds,
    components: opts.components,
    allowed_mentions: NO_PINGS,
    flags: opts.ephemeral ? MessageFlags.Ephemeral : undefined,
  };
}

/** An immediate reply (type 4). */
export function reply(content: string, opts: MessageOptions = {}): APIInteractionResponse {
  return { type: InteractionResponseType.ChannelMessageWithSource, data: messageData(content, opts) };
}

export function ephemeral(content: string, opts: Omit<MessageOptions, "ephemeral"> = {}): APIInteractionResponse {
  return reply(content, { ...opts, ephemeral: true });
}

/** "Bot is thinking…" for commands and modals (type 5). The reply comes later via @original. */
export function deferredReply(isEphemeral = false): APIInteractionResponse {
  return {
    type: InteractionResponseType.DeferredChannelMessageWithSource,
    data: isEphemeral ? { flags: MessageFlags.Ephemeral } : {},
  };
}

/** Acknowledge a button or menu without changing its message yet (type 6). */
export function deferredUpdate(): APIInteractionResponse {
  return { type: InteractionResponseType.DeferredMessageUpdate };
}

/** Replace the message a button or menu sits on (type 7). */
export function updateMessage(data: APIInteractionResponseCallbackData): APIInteractionResponse {
  return { type: InteractionResponseType.UpdateMessage, data: { allowed_mentions: NO_PINGS, ...data } };
}

/** A pop-up form with one long text box. */
export function textModal(opts: {
  customId: string;
  title: string;
  label: string;
  inputId: string;
  placeholder?: string;
  maxLength?: number;
  description?: string;
}): APIInteractionResponse {
  return {
    type: InteractionResponseType.Modal,
    data: {
      custom_id: opts.customId,
      title: truncate(opts.title, 45),
      components: [
        {
          type: ComponentType.Label,
          label: truncate(opts.label, 45),
          description: opts.description ? truncate(opts.description, 100) : undefined,
          component: {
            type: ComponentType.TextInput,
            custom_id: opts.inputId,
            style: TextInputStyle.Paragraph,
            required: true,
            max_length: opts.maxLength ?? LIMITS.modalText,
            placeholder: opts.placeholder ? truncate(opts.placeholder, 100) : undefined,
          },
        },
      ],
    },
  };
}

/** Reads a text input's value from a modal submission (handles both label and row layouts). */
export function modalValue(data: APIModalSubmission, inputId: string): string | undefined {
  const walk = (node: unknown): string | undefined => {
    if (!node || typeof node !== "object") return undefined;
    const n = node as { custom_id?: string; value?: unknown; component?: unknown; components?: unknown[] };
    if (n.custom_id === inputId && typeof n.value === "string") return n.value;
    if (n.component) {
      const found = walk(n.component);
      if (found !== undefined) return found;
    }
    for (const child of n.components ?? []) {
      const found = walk(child);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  for (const c of data.components) {
    const found = walk(c);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function button(
  customId: string,
  label: string,
  style: (typeof ButtonStyle)[keyof typeof ButtonStyle] = ButtonStyle.Secondary,
  disabled = false,
): APIButtonComponent {
  return { type: ComponentType.Button, custom_id: customId, label: truncate(label, LIMITS.buttonLabel), style, disabled };
}

/** Lays buttons out in rows of five, at most five rows (25 buttons). Extra buttons are dropped. */
export function buttonRows(buttons: APIButtonComponent[]): APIActionRowComponent<APIComponentInMessageActionRow>[] {
  const rows: APIActionRowComponent<APIComponentInMessageActionRow>[] = [];
  const max = LIMITS.buttonsPerRow * LIMITS.rowsPerMessage;
  for (let i = 0; i < Math.min(buttons.length, max); i += LIMITS.buttonsPerRow) {
    rows.push({ type: ComponentType.ActionRow, components: buttons.slice(i, i + LIMITS.buttonsPerRow) });
  }
  return rows;
}
