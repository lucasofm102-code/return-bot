/**
 * /setup: finds or creates the bot's channels and remembers their IDs. Creating channels needs
 * the "Manage Channels" permission; without it the bot uses channels you created yourself and
 * tells you which ones are missing.
 */
import type { APIChannel } from "discord-api-types/v10";
import type { Deps } from "../deps";
import { CHANNELS, channelKey, setSetting, type ChannelName } from "../db/settings";
import { DiscordApiError } from "../discord/api";
import { ChannelType } from "../discord/constants";
import { replyToInteraction } from "../discord/reply";
import { refreshBoard } from "../tasks/board";
import { deferWork, type CommandHandler } from "./context";

const TOPICS: Record<ChannelName, string> = {
  "check-in": "Daily check-in post. Press Check in or use /checkin.",
  tasks: "The task board (pinned) lives here.",
  weekly: "Weekly report and priority vote.",
  decisions: "Decisions we've made. /decide to add one.",
  expenses: "Shared expenses. /expense add to log one.",
  notes: "Call notes from uploaded transcripts.",
  changelog: "Every change the bot makes, one message per action.",
};

export interface SetupOutcome {
  found: ChannelName[];
  created: ChannelName[];
  missing: ChannelName[];
}

export async function runSetup(deps: Deps): Promise<SetupOutcome> {
  const channels = await deps.discord.listGuildChannels(deps.config.guildId);
  const text: Array<{ id: string; name?: string | null }> = channels.filter((c: APIChannel) => c.type === ChannelType.GuildText);
  const outcome: SetupOutcome = { found: [], created: [], missing: [] };
  let canCreate = true;

  for (const name of CHANNELS) {
    let channel: { id: string } | undefined = text.find((c) => c.name === name);
    if (channel) {
      outcome.found.push(name);
    } else if (canCreate) {
      try {
        channel = await deps.discord.createTextChannel(deps.config.guildId, name, TOPICS[name]);
        outcome.created.push(name);
      } catch (err) {
        if (err instanceof DiscordApiError && err.status === 403) {
          canCreate = false; // no Manage Channels permission: stop trying
        } else {
          throw err;
        }
      }
    }
    if (channel) await setSetting(deps.db, channelKey(name), channel.id, deps.now());
    else outcome.missing.push(name);
  }
  return outcome;
}

export function setupSummary(outcome: SetupOutcome): string {
  const lines = ["**Setup**"];
  if (outcome.found.length) lines.push(`✅ Found: ${outcome.found.map((n) => `#${n}`).join(", ")}`);
  if (outcome.created.length) lines.push(`🆕 Created: ${outcome.created.map((n) => `#${n}`).join(", ")}`);
  if (outcome.missing.length) {
    lines.push(
      `❌ Missing: ${outcome.missing.map((n) => `#${n}`).join(", ")}`,
      "I couldn't create these (I don't have the Manage Channels permission). Create them yourself with exactly these names, then run /setup again.",
    );
  } else {
    lines.push("All channels are ready. The task board is in #tasks.");
  }
  return lines.join("\n");
}

export const setupCommand: CommandHandler = async (ctx) =>
  deferWork(
    ctx,
    async (ref) => {
      const outcome = await runSetup(ctx.deps);
      await refreshBoard(ctx.deps).catch((err) => console.error("Board refresh after setup failed", err));
      await replyToInteraction(ctx.deps, ref, { content: setupSummary(outcome) });
    },
    { ephemeral: true },
  );
