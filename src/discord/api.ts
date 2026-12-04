import type { APIChannel, APIGuildMember, APIMessage } from "discord-api-types/v10";
import { NO_PINGS } from "./responses";

const API_BASE = "https://discord.com/api/v10";
const USER_AGENT = "DiscordBot (https://discord.com/developers, 1.0)";

export class DiscordApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: number | undefined,
    message: string,
  ) {
    super(message);
    this.name = "DiscordApiError";
  }
}

export interface FileAttachment {
  name: string;
  data: string | Uint8Array;
  contentType?: string;
}

/** A message body as Discord's REST API takes it. */
export type MessageBody = Record<string, unknown>;

interface RequestOptions {
  auth?: boolean;
  files?: FileAttachment[];
  reason?: string;
}

/**
 * A small Discord REST client. `fetchImpl` is injectable so tests can record requests
 * instead of reaching Discord.
 */
export class DiscordApi {
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly token: string,
    private readonly applicationId: string,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchImpl = fetchImpl ?? ((input, init) => fetch(input, init));
  }

  async request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { "User-Agent": USER_AGENT };
      if (opts.auth !== false) headers.Authorization = `Bot ${this.token}`;
      if (opts.reason) headers["X-Audit-Log-Reason"] = encodeURIComponent(opts.reason);
      let payload: BodyInit | undefined;
      if (opts.files && opts.files.length > 0) {
        const form = new FormData();
        const json = { ...(body as object), attachments: opts.files.map((f, i) => ({ id: i, filename: f.name })) };
        form.append("payload_json", JSON.stringify(json));
        opts.files.forEach((f, i) => {
          form.append(`files[${i}]`, new Blob([f.data], { type: f.contentType ?? "application/octet-stream" }), f.name);
        });
        payload = form;
      } else if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        payload = JSON.stringify(body);
      }

      const res = await this.fetchImpl(`${API_BASE}${path}`, { method, headers, body: payload });
      if (res.status === 429 && attempt < 2) {
        const info = (await res.json().catch(() => ({}))) as { retry_after?: number };
        const waitMs = Math.min(5000, Math.max(100, (info.retry_after ?? 1) * 1000));
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        continue;
      }
      if (!res.ok) {
        const info = (await res.json().catch(() => ({}))) as { code?: number; message?: string };
        throw new DiscordApiError(res.status, info.code, `Discord ${method} ${path} failed: ${res.status} ${info.message ?? ""}`.trim());
      }
      if (res.status === 204) return undefined as T;
      const text = await res.text();
      return (text ? JSON.parse(text) : undefined) as T;
    }
  }

  // Messages -----------------------------------------------------------------

  sendMessage(channelId: string, body: MessageBody, files?: FileAttachment[]): Promise<APIMessage> {
    return this.request("POST", `/channels/${channelId}/messages`, { allowed_mentions: NO_PINGS, ...body }, { files });
  }

  editMessage(channelId: string, messageId: string, body: MessageBody): Promise<APIMessage> {
    return this.request("PATCH", `/channels/${channelId}/messages/${messageId}`, { allowed_mentions: NO_PINGS, ...body });
  }

  deleteMessage(channelId: string, messageId: string): Promise<void> {
    return this.request("DELETE", `/channels/${channelId}/messages/${messageId}`);
  }

  /** Pins need the bot's "Pin Messages" permission in the channel. */
  pinMessage(channelId: string, messageId: string): Promise<void> {
    return this.request("PUT", `/channels/${channelId}/pins/${messageId}`);
  }

  /** Opens (or reuses) a DM channel with the user and sends the message there. */
  async sendDm(userId: string, body: MessageBody, files?: FileAttachment[]): Promise<APIMessage> {
    const channel = await this.request<{ id: string }>("POST", "/users/@me/channels", { recipient_id: userId });
    return this.sendMessage(channel.id, body, files);
  }

  // Guild ----------------------------------------------------------------------

  listGuildChannels(guildId: string): Promise<APIChannel[]> {
    return this.request("GET", `/guilds/${guildId}/channels`);
  }

  /** Needs the "Manage Channels" permission. */
  createTextChannel(guildId: string, name: string, topic?: string): Promise<APIChannel> {
    return this.request("POST", `/guilds/${guildId}/channels`, { name, type: 0, topic }, { reason: "Return bot /setup" });
  }

  getGuildMember(guildId: string, userId: string): Promise<APIGuildMember> {
    return this.request("GET", `/guilds/${guildId}/members/${userId}`);
  }

  // Interaction webhooks (authorised by the interaction token, valid for 15 minutes) ---

  editOriginal(interactionToken: string, body: MessageBody, files?: FileAttachment[]): Promise<APIMessage> {
    return this.request(
      "PATCH",
      `/webhooks/${this.applicationId}/${interactionToken}/messages/@original`,
      { allowed_mentions: NO_PINGS, ...body },
      { auth: false, files },
    );
  }

  followup(interactionToken: string, body: MessageBody, files?: FileAttachment[]): Promise<APIMessage> {
    return this.request(
      "POST",
      `/webhooks/${this.applicationId}/${interactionToken}`,
      { allowed_mentions: NO_PINGS, ...body },
      { auth: false, files },
    );
  }
}
