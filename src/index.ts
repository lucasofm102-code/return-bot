/**
 * Worker entry point.
 * - fetch: Discord HTTP interactions (signature-checked, then routed).
 * - scheduled: the 15-minute cron trigger that runs due jobs in TIMEZONE.
 * - ClaudeWorkflow: the Workflow class every Claude call runs in.
 */
import type { APIInteraction } from "discord-api-types/v10";
import { InteractionResponseType, InteractionType } from "./discord/constants";
import { ConfigError } from "./config";
import { createDeps } from "./deps";
import { verifyDiscordRequest } from "./discord/verify";
import { ephemeral } from "./discord/responses";
import type { Env } from "./env";
import { handleInteraction } from "./router";
import { runScheduled } from "./scheduler/dispatcher";

export { ClaudeWorkflow } from "./workflows/claude-workflow";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    if (request.method === "GET") return new Response("Return Agency bot is running.\n");
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    const verified = await verifyDiscordRequest(request, env.DISCORD_PUBLIC_KEY ?? "");
    if (!verified.ok) return new Response("Invalid request signature", { status: 401 });

    let interaction: APIInteraction;
    try {
      interaction = JSON.parse(verified.body) as APIInteraction;
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    if (interaction.type === InteractionType.Ping) return json({ type: InteractionResponseType.Pong });

    let deps;
    try {
      deps = createDeps(env);
    } catch (err) {
      if (err instanceof ConfigError) {
        return json(ephemeral(`The bot isn't fully set up yet. Please fix wrangler.toml:\n• ${err.problems.join("\n• ")}`));
      }
      throw err;
    }
    return json(await handleInteraction(interaction, deps, (p) => ctx.waitUntil(p)));
  },

  async scheduled(controller, env, ctx): Promise<void> {
    let deps;
    try {
      deps = createDeps(env);
    } catch (err) {
      console.error("Skipping scheduled jobs: configuration problem", err);
      return;
    }
    ctx.waitUntil(runScheduled(deps, new Date(controller.scheduledTime)));
  },
} satisfies ExportedHandler<Env>;
