/**
 * Registers the bot's slash commands on the Discord server. Runs at the end of every
 * Workers Build (npm run build). Reads:
 *   - DISCORD_APPLICATION_ID and DISCORD_TOKEN from the build secrets (environment variables),
 *   - GUILD_ID and EXPENSE_CATEGORIES from wrangler.toml.
 * If something is missing it explains what and skips, so the first deploy can still finish.
 */
import { readFile } from "node:fs/promises";
import { parse } from "smol-toml";
import { commandDefinitions } from "../src/commands/definitions";
import { parseCategories } from "../src/config";

async function main(): Promise<void> {
  const toml = parse(await readFile(new URL("../wrangler.toml", import.meta.url), "utf8")) as { vars?: Record<string, unknown> };
  const vars = toml.vars ?? {};
  const fromVars = (name: string) => (typeof vars[name] === "string" ? (vars[name] as string).trim() : "");

  const applicationId = (process.env.DISCORD_APPLICATION_ID ?? "").trim() || fromVars("DISCORD_APPLICATION_ID");
  const token = (process.env.DISCORD_TOKEN ?? "").trim();
  const guildId = fromVars("GUILD_ID");

  const missing: string[] = [];
  if (!applicationId) missing.push("DISCORD_APPLICATION_ID (build secret)");
  if (!token) missing.push("DISCORD_TOKEN (build secret)");
  if (!/^\d{17,20}$/.test(guildId)) missing.push("GUILD_ID (in wrangler.toml)");
  if (missing.length > 0) {
    console.warn(`Skipping slash-command registration. Missing: ${missing.join(", ")}. See the README.`);
    return;
  }

  const commands = commandDefinitions({ expenseCategories: parseCategories(fromVars("EXPENSE_CATEGORIES") || "Other") });
  const res = await fetch(`https://discord.com/api/v10/applications/${applicationId}/guilds/${guildId}/commands`, {
    method: "PUT",
    headers: {
      Authorization: `Bot ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "DiscordBot (https://discord.com/developers, 1.0)",
    },
    body: JSON.stringify(commands),
  });
  if (!res.ok) {
    console.error(`Registering slash commands failed: ${res.status} ${await res.text()}`);
    process.exit(1);
  }
  console.log(`Registered ${commands.length} slash command(s) on server ${guildId}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
