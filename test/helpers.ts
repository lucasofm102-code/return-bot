import { env } from "cloudflare:test";
import type { APIInteraction } from "discord-api-types/v10";
import { InteractionType } from "../src/discord/constants";
import type { z } from "zod";
import { interpretMessage, type ClaudeClient, type ClaudeRequest, type ClaudeResult, type RawClaudeMessage } from "../src/claude/client";
import { loadConfig, type Config } from "../src/config";
import { upsertMember } from "../src/db/members";
import type { Deps, JobStarter } from "../src/deps";
import { DiscordApi } from "../src/discord/api";
import { runJob } from "../src/workflows/registry";
import { immediateSteps, type StepRunner } from "../src/workflows/runtime";
import type { JobParams } from "../src/workflows/types";

export const GUILD = "100000000000000001";
export const TEAM_ROLE = "200000000000000002";
export const APP_ID = "300000000000000003";
export const ALEX = "400000000000000004";
export const SAM = "500000000000000005";
export const OUTSIDER = "600000000000000006";

export function testConfig(overrides: Partial<Record<string, string>> = {}): Config {
  return loadConfig({
    GUILD_ID: GUILD,
    TEAM_ROLE_ID: TEAM_ROLE,
    DISCORD_APPLICATION_ID: APP_ID,
    TIMEZONE: "Europe/Lisbon",
    CHECKIN_TIME: "10:00",
    WEEKLY_DAY: "Monday",
    WEEKLY_TIME: "10:00",
    VOTE_HOURS: "24",
    CURRENCY: "EUR",
    EXPENSE_SPLIT: "50/50",
    EXPENSE_CATEGORIES: "Software,Hosting,Hardware,Content,Marketing,Other",
    ...overrides,
  });
}

// --- Fake Discord -----------------------------------------------------------

export interface RecordedRequest {
  method: string;
  path: string;
  body: any;
}

export type DiscordResponder = (req: RecordedRequest) => Response | undefined;

/** A fetch replacement that records Discord REST calls and answers them plausibly. */
export class FakeDiscord {
  readonly requests: RecordedRequest[] = [];
  private nextId = 1000;
  private responders: DiscordResponder[] = [];
  private readonly files = new Map<string, string>();

  /** Makes a file downloadable at a CDN URL (for uploaded attachments). */
  serveFile(url: string, content: string): void {
    this.files.set(url, content);
  }

  /** Add a custom answer for some requests (checked before the defaults). */
  on(responder: DiscordResponder): void {
    this.responders.push(responder);
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== "discord.com") {
      const file = this.files.get(url.href);
      this.requests.push({ method: init?.method ?? "GET", path: url.href, body: undefined });
      return file === undefined ? new Response("Not found", { status: 404 }) : new Response(file);
    }
    const path = url.pathname.replace(/^\/api\/v10/, "");
    let body: any = undefined;
    if (init?.body instanceof FormData) {
      const payload = init.body.get("payload_json");
      body = { ...(payload ? JSON.parse(String(payload)) : {}), files: [...init.body.keys()].filter((k) => k.startsWith("files[")) };
      body.fileContents = await Promise.all(
        [...init.body.entries()].filter(([k]) => k.startsWith("files[")).map(async ([, v]) => ((v as Blob).text ? await (v as Blob).text() : String(v))),
      );
    } else if (typeof init?.body === "string") {
      body = JSON.parse(init.body);
    }
    const req: RecordedRequest = { method: init?.method ?? "GET", path, body };
    this.requests.push(req);
    for (const r of this.responders) {
      const res = r(req);
      if (res) return res;
    }
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
    if (req.method === "POST" && path === "/users/@me/channels") return json({ id: `dm-${body.recipient_id}` });
    if (req.method === "POST" && /^\/channels\/[^/]+\/messages$/.test(path)) {
      return json({ id: String(this.nextId++), channel_id: path.split("/")[2], content: body?.content ?? "" });
    }
    if (req.method === "PATCH" || (req.method === "POST" && path.startsWith("/webhooks/"))) {
      return json({ id: String(this.nextId++), channel_id: "c-webhook", content: body?.content ?? "" });
    }
    if (req.method === "PUT" || req.method === "DELETE") return new Response(null, { status: 204 });
    if (req.method === "GET" && /^\/guilds\/[^/]+\/channels$/.test(path)) return json([]);
    return json({});
  };

  find(method: string, pathPattern: RegExp): RecordedRequest[] {
    return this.requests.filter((r) => r.method === method && pathPattern.test(r.path));
  }

  /** Messages posted to a channel (by channel ID). */
  messagesTo(channelId: string): any[] {
    return this.find("POST", new RegExp(`^/channels/${channelId}/messages$`)).map((r) => r.body);
  }

  dms(userId: string): any[] {
    return this.messagesTo(`dm-${userId}`);
  }

  /** Bodies sent to the interaction's @original reply. */
  originalEdits(): any[] {
    return this.find("PATCH", /\/messages\/@original$/).map((r) => r.body);
  }
}

// --- Fake Claude ------------------------------------------------------------

export type FakeReply = RawClaudeMessage | ((request: ClaudeRequest<unknown>) => RawClaudeMessage);

export function claudeJson(data: unknown): RawClaudeMessage {
  return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(data) }] };
}

export function claudeRefusal(category = "general_harms"): RawClaudeMessage {
  return { stop_reason: "refusal", stop_details: { category }, content: [] };
}

/** Returns queued replies in order, through the same stop_reason checks and zod validation as production. */
export class FakeClaude implements ClaudeClient {
  readonly requests: ClaudeRequest<unknown>[] = [];
  constructor(private readonly replies: FakeReply[] = []) {}

  queue(reply: FakeReply): void {
    this.replies.push(reply);
  }

  async structured<T>(request: ClaudeRequest<T>): Promise<ClaudeResult<T>> {
    this.requests.push(request as ClaudeRequest<unknown>);
    const next = this.replies.shift();
    if (!next) throw new Error(`FakeClaude has no reply queued for ${request.purpose}`);
    const raw = typeof next === "function" ? next(request as ClaudeRequest<unknown>) : next;
    return interpretMessage(raw, request.schema as z.ZodType<T>);
  }
}

// --- Fake Workflow starter -------------------------------------------------------

export class FakeJobs implements JobStarter {
  readonly started: Array<{ id: string; params: JobParams }> = [];
  /** Started but not yet run by runStartedJobs. */
  readonly queued: Array<{ id: string; params: JobParams }> = [];
  async start(id: string, params: JobParams): Promise<"started" | "exists"> {
    if (this.started.some((s) => s.id === id)) return "exists";
    this.started.push({ id, params });
    this.queued.push({ id, params });
    return "started";
  }
}

/** Runs every Workflow job started so far, the way the Workflow would (steps run once, in order). */
export async function runStartedJobs(deps: TestDeps, steps: StepRunner = immediateSteps): Promise<void> {
  while (deps.fakeJobs.queued.length) {
    const job = deps.fakeJobs.queued.shift()!;
    await runJob(job.params, { deps, step: steps, instanceId: job.id });
  }
}

// --- Deps -------------------------------------------------------------------------

export interface TestDeps extends Deps {
  fakeDiscord: FakeDiscord;
  fakeClaude: FakeClaude;
  fakeJobs: FakeJobs;
  setNow(date: Date | string): void;
}

export function makeDeps(opts: { config?: Config; now?: string } = {}): TestDeps {
  const fakeDiscord = new FakeDiscord();
  const fakeClaude = new FakeClaude();
  const fakeJobs = new FakeJobs();
  let now = new Date(opts.now ?? "2026-12-04T10:00:00.000Z");
  const config = opts.config ?? testConfig();
  return {
    config,
    db: env.DB,
    discord: new DiscordApi("test-token", config.applicationId, fakeDiscord.fetch),
    claude: fakeClaude,
    jobs: fakeJobs,
    now: () => now,
    http: fakeDiscord.fetch,
    fakeDiscord,
    fakeClaude,
    fakeJobs,
    setNow(date) {
      now = new Date(date);
    },
  };
}

/** Records Alex and Sam as team members. */
export async function seedMembers(deps: Deps): Promise<void> {
  await upsertMember(deps.db, { userId: ALEX, name: "Alex" }, new Date("2026-11-01T00:00:00Z"));
  await upsertMember(deps.db, { userId: SAM, name: "Sam" }, new Date("2026-11-01T00:00:01Z"));
}

// --- Interactions -----------------------------------------------------------------

export function member(userId = ALEX, roles = [TEAM_ROLE]) {
  return {
    user: { id: userId, username: userId === ALEX ? "alex" : userId === SAM ? "sam" : "someone", global_name: userId === ALEX ? "Alex" : userId === SAM ? "Sam" : "Someone", discriminator: "0", avatar: null },
    roles,
    nick: null,
    joined_at: "2026-01-01T00:00:00Z",
    deaf: false,
    mute: false,
    flags: 0,
    permissions: "0",
  };
}

const base = (userId: string, roles: string[], guildId = GUILD) => ({
  id: "900000000000000009",
  application_id: APP_ID,
  token: "interaction-token",
  version: 1,
  guild_id: guildId,
  channel: { id: "channel-here", type: 0 },
  channel_id: "channel-here",
  member: member(userId, roles),
  app_permissions: "0",
  locale: "en-US",
  entitlements: [],
  authorizing_integration_owners: {},
  context: 0,
});

type Opt = { name: string; type: number; value?: unknown; options?: Opt[] };

/** Builds a slash-command interaction, e.g. command("task", [sub("add", [opt("title", 3, "Logo")])]). */
export function command(
  name: string,
  options: Opt[] = [],
  opts: { user?: string; roles?: string[]; guildId?: string; resolved?: unknown } = {},
): APIInteraction {
  return {
    ...base(opts.user ?? ALEX, opts.roles ?? [TEAM_ROLE], opts.guildId),
    type: InteractionType.ApplicationCommand,
    data: { id: "1", name, type: 1, options, resolved: opts.resolved },
  } as unknown as APIInteraction;
}

export const sub = (name: string, options: Opt[] = []): Opt => ({ name, type: 1, options });
export const str = (name: string, value: string): Opt => ({ name, type: 3, value });
export const int = (name: string, value: number): Opt => ({ name, type: 4, value });
export const num = (name: string, value: number): Opt => ({ name, type: 10, value });
export const bool = (name: string, value: boolean): Opt => ({ name, type: 5, value });
export const userOpt = (name: string, value: string): Opt => ({ name, type: 6, value });
export const attachmentOpt = (name: string, value: string): Opt => ({ name, type: 11, value });

export function resolvedAttachment(a: { id: string; filename: string; content: string; url?: string; size?: number }) {
  const url = a.url ?? `https://cdn.discordapp.com/attachments/1/2/${a.filename}`;
  return {
    attachments: {
      [a.id]: { id: a.id, filename: a.filename, size: a.size ?? new TextEncoder().encode(a.content).length, url, proxy_url: url, content_type: "text/plain" },
    },
  };
}

export function resolvedMembers(...users: Array<{ id: string; roles: string[]; name: string }>) {
  return {
    users: Object.fromEntries(users.map((u) => [u.id, { id: u.id, username: u.name.toLowerCase(), global_name: u.name, discriminator: "0", avatar: null }])),
    members: Object.fromEntries(users.map((u) => [u.id, { roles: u.roles, nick: null, joined_at: "2026-01-01T00:00:00Z", permissions: "0", flags: 0 }])),
  };
}

export function component(
  customId: string,
  opts: { user?: string; values?: string[]; message?: unknown; componentType?: number } = {},
): APIInteraction {
  return {
    ...base(opts.user ?? ALEX, [TEAM_ROLE]),
    type: InteractionType.MessageComponent,
    message: opts.message ?? { id: "msg-1", channel_id: "channel-here", content: "", components: [] },
    data: { custom_id: customId, component_type: opts.componentType ?? (opts.values ? 3 : 2), values: opts.values },
  } as unknown as APIInteraction;
}

export function modalSubmit(customId: string, fields: Record<string, string>, opts: { user?: string } = {}): APIInteraction {
  return {
    ...base(opts.user ?? ALEX, [TEAM_ROLE]),
    type: InteractionType.ModalSubmit,
    data: {
      custom_id: customId,
      components: Object.entries(fields).map(([id, value]) => ({ type: 18, id: 1, component: { type: 4, id: 2, custom_id: id, value } })),
    },
  } as unknown as APIInteraction;
}

/** Collects waitUntil promises so a test can await background work. */
export function backgroundCollector() {
  const pending: Promise<unknown>[] = [];
  return {
    waitUntil: (p: Promise<unknown>) => {
      pending.push(p);
    },
    async flush() {
      while (pending.length) await pending.shift();
    },
  };
}
