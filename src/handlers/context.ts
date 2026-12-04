import type {
  APIApplicationCommandInteractionDataBasicOption,
  APIApplicationCommandInteractionDataOption,
  APIAttachment,
  APIChatInputApplicationCommandInteraction,
  APIInteraction,
  APIInteractionDataResolved,
  APIInteractionResponse,
  APIMessageComponentInteraction,
  APIModalSubmitInteraction,
} from "discord-api-types/v10";
import { ApplicationCommandOptionType } from "../discord/constants";
import type { Deps } from "../deps";
import { replyToInteraction } from "../discord/reply";
import { deferredReply, deferredUpdate } from "../discord/responses";
import type { InteractionRef } from "../workflows/types";

export interface HandlerContext<I extends APIInteraction = APIInteraction> {
  deps: Deps;
  interaction: I;
  user: { id: string; name: string };
  waitUntil(promise: Promise<unknown>): void;
}

/** Reads slash-command options by name. */
export class CommandOptions {
  constructor(
    private readonly options: Map<string, APIApplicationCommandInteractionDataBasicOption>,
    private readonly resolved?: APIInteractionDataResolved,
  ) {}

  private raw(name: string): unknown {
    return this.options.get(name)?.value;
  }

  string(name: string): string | undefined {
    const v = this.raw(name);
    return typeof v === "string" ? v : undefined;
  }

  integer(name: string): number | undefined {
    const v = this.raw(name);
    return typeof v === "number" ? Math.trunc(v) : undefined;
  }

  number(name: string): number | undefined {
    const v = this.raw(name);
    return typeof v === "number" ? v : undefined;
  }

  boolean(name: string): boolean | undefined {
    const v = this.raw(name);
    return typeof v === "boolean" ? v : undefined;
  }

  /** A user option's ID. */
  user(name: string): string | undefined {
    return this.string(name);
  }

  /** Roles of a user picked in a user option (only present for server members). */
  userRoles(name: string): string[] | undefined {
    const id = this.user(name);
    return id ? this.resolved?.members?.[id]?.roles : undefined;
  }

  userName(name: string): string | undefined {
    const id = this.user(name);
    if (!id) return undefined;
    const member = this.resolved?.members?.[id];
    const user = this.resolved?.users?.[id];
    return member?.nick ?? user?.global_name ?? user?.username;
  }

  attachment(name: string): APIAttachment | undefined {
    const id = this.string(name);
    return id ? this.resolved?.attachments?.[id] : undefined;
  }
}

/** "task add", "tasks", "admin run" ... plus the options of the innermost subcommand. */
export function commandKey(interaction: APIChatInputApplicationCommandInteraction): { key: string; options: CommandOptions } {
  const parts = [interaction.data.name];
  let options: APIApplicationCommandInteractionDataOption[] = interaction.data.options ?? [];
  for (;;) {
    const sub = options.find(
      (o) => o.type === ApplicationCommandOptionType.Subcommand || o.type === ApplicationCommandOptionType.SubcommandGroup,
    );
    if (!sub || !("options" in sub)) break;
    parts.push(sub.name);
    options = (sub.options ?? []) as APIApplicationCommandInteractionDataOption[];
  }
  const map = new Map<string, APIApplicationCommandInteractionDataBasicOption>();
  for (const o of options) {
    if (o.type !== ApplicationCommandOptionType.Subcommand && o.type !== ApplicationCommandOptionType.SubcommandGroup) {
      map.set(o.name, o as APIApplicationCommandInteractionDataBasicOption);
    }
  }
  return { key: parts.join(" "), options: new CommandOptions(map, interaction.data.resolved) };
}

export type CommandHandler = (
  ctx: HandlerContext<APIChatInputApplicationCommandInteraction>,
  options: CommandOptions,
) => Promise<APIInteractionResponse>;
export type ComponentHandler = (ctx: HandlerContext<APIMessageComponentInteraction>, args: string[]) => Promise<APIInteractionResponse>;
export type ModalHandler = (ctx: HandlerContext<APIModalSubmitInteraction>, args: string[]) => Promise<APIInteractionResponse>;

export function interactionRef(ctx: HandlerContext, ephemeral = false): InteractionRef {
  return { token: ctx.interaction.token, channelId: ctx.interaction.channel?.id, userId: ctx.user.id, ephemeral };
}

/**
 * Answers Discord straight away with a deferred response (type 5, or type 6 for buttons and
 * menus) and finishes `work` in the background. Anything that calls Claude uses this to save
 * its input and start a Workflow; if that fails the person sees an error instead of a spinner.
 */
export function deferWork(
  ctx: HandlerContext,
  work: (ref: InteractionRef) => Promise<void>,
  opts: { ephemeral?: boolean; component?: boolean } = {},
): APIInteractionResponse {
  const ref = interactionRef(ctx, opts.ephemeral);
  ctx.waitUntil(
    work(ref).catch(async (err) => {
      console.error("Background work failed", err);
      await replyToInteraction(ctx.deps, ref, {
        content: "Sorry, something went wrong while handling that. Please try again in a minute.",
      }).catch((e) => console.error("Could not report the error", e));
    }),
  );
  return opts.component ? deferredUpdate() : deferredReply(opts.ephemeral);
}
