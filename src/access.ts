import type { APIInteraction } from "discord-api-types/v10";
import type { Config } from "./config";

export type AccessResult =
  | { ok: true; user: { id: string; name: string } }
  | { ok: false; message: string };

/** Only our server, and only members with the team role. */
export function checkAccess(interaction: APIInteraction, config: Config): AccessResult {
  if (interaction.guild_id !== config.guildId || !interaction.member) {
    return { ok: false, message: "This bot only works inside the Return Agency server." };
  }
  if (!interaction.member.roles.includes(config.teamRoleId)) {
    return { ok: false, message: "You need the Team role to use this bot." };
  }
  const u = interaction.member.user;
  return { ok: true, user: { id: u.id, name: interaction.member.nick ?? u.global_name ?? u.username } };
}
