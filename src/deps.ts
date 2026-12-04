/**
 * Everything handlers and jobs need from the outside world, in one object. Production code
 * builds it from the Worker environment; tests build it with fakes (no Discord, no Claude).
 */
import { AnthropicClaude, type ClaudeClient } from "./claude/client";
import { loadConfig, type Config } from "./config";
import { DiscordApi } from "./discord/api";
import type { Env } from "./env";
import type { JobParams } from "./workflows/types";

export interface JobStarter {
  /** Starts a Workflow instance. Instance IDs are unique, so starting the same ID twice is a no-op. */
  start(id: string, params: JobParams): Promise<"started" | "exists">;
}

export interface Deps {
  config: Config;
  db: D1Database;
  discord: DiscordApi;
  claude: ClaudeClient;
  jobs: JobStarter;
  now: () => Date;
  /** Plain HTTP, for downloading uploaded files from Discord's CDN. */
  http: typeof fetch;
}

/** Workflow instance IDs allow letters, digits, "-" and "_" (max 100 characters). */
export function instanceId(...parts: Array<string | number>): string {
  return parts
    .map(String)
    .join("-")
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .slice(0, 100);
}

export class WorkflowJobStarter implements JobStarter {
  constructor(private readonly workflow: Workflow<JobParams>) {}

  async start(id: string, params: JobParams): Promise<"started" | "exists"> {
    try {
      await this.workflow.create({ id, params });
      return "started";
    } catch (err) {
      // The ID is taken if the instance already exists; anything else is a real error.
      const existing = await this.workflow.get(id).catch(() => null);
      if (existing) return "exists";
      throw err;
    }
  }
}

export function createDeps(env: Env): Deps {
  const config = loadConfig(env);
  let claude: ClaudeClient | undefined;
  return {
    config,
    db: env.DB,
    discord: new DiscordApi(env.DISCORD_TOKEN, config.applicationId),
    get claude() {
      claude ??= new AnthropicClaude(env.ANTHROPIC_API_KEY);
      return claude;
    },
    jobs: new WorkflowJobStarter(env.CLAUDE_WORKFLOW),
    now: () => new Date(),
    http: (input, init) => fetch(input, init),
  };
}
