import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { verifyDiscordRequest } from "../src/discord/verify";
import { command, OUTSIDER } from "./helpers";

const encoder = new TextEncoder();
const toHex = (buf: ArrayBuffer | Uint8Array) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function keyPair() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicKeyHex = toHex((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return { pair, publicKeyHex };
}

async function signedRequest(privateKey: CryptoKey, body: string, opts: { timestamp?: string; tamperBody?: string } = {}) {
  const timestamp = opts.timestamp ?? String(Math.floor(Date.now() / 1000));
  const signature = toHex(await crypto.subtle.sign("Ed25519", privateKey, encoder.encode(timestamp + body)));
  return new Request("https://bot.example/", {
    method: "POST",
    headers: { "X-Signature-Ed25519": signature, "X-Signature-Timestamp": timestamp, "Content-Type": "application/json" },
    body: opts.tamperBody ?? body,
  });
}

async function callWorker(request: Request, publicKeyHex: string) {
  const ctx = createExecutionContext();
  const res = await worker.fetch(request as Request<unknown, IncomingRequestCfProperties>, { ...env, DISCORD_PUBLIC_KEY: publicKeyHex }, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("signature check", () => {
  it("accepts a correctly signed request", async () => {
    const { pair, publicKeyHex } = await keyPair();
    const result = await verifyDiscordRequest(await signedRequest(pair.privateKey, '{"type":1}'), publicKeyHex);
    expect(result).toEqual({ ok: true, body: '{"type":1}' });
  });

  it("rejects requests without signature headers", async () => {
    const { publicKeyHex } = await keyPair();
    const res = await callWorker(new Request("https://bot.example/", { method: "POST", body: '{"type":1}' }), publicKeyHex);
    expect(res.status).toBe(401);
  });

  it("rejects a tampered body", async () => {
    const { pair, publicKeyHex } = await keyPair();
    const res = await callWorker(await signedRequest(pair.privateKey, '{"type":1}', { tamperBody: '{"type":2}' }), publicKeyHex);
    expect(res.status).toBe(401);
  });

  it("rejects a signature made with a different key", async () => {
    const signer = await keyPair();
    const other = await keyPair();
    const res = await callWorker(await signedRequest(signer.pair.privateKey, '{"type":1}'), other.publicKeyHex);
    expect(res.status).toBe(401);
  });

  it("rejects a changed timestamp", async () => {
    const { pair, publicKeyHex } = await keyPair();
    const req = await signedRequest(pair.privateKey, '{"type":1}', { timestamp: "1700000000" });
    req.headers.set("X-Signature-Timestamp", "1700000001");
    expect((await callWorker(req, publicKeyHex)).status).toBe(401);
  });

  it("rejects malformed signatures and keys", async () => {
    const { pair, publicKeyHex } = await keyPair();
    const bad = await signedRequest(pair.privateKey, '{"type":1}');
    bad.headers.set("X-Signature-Ed25519", "not-hex");
    expect((await callWorker(bad, publicKeyHex)).status).toBe(401);
    expect((await callWorker(await signedRequest(pair.privateKey, '{"type":1}'), "abcd")).status).toBe(401);
    expect((await callWorker(await signedRequest(pair.privateKey, '{"type":1}'), "")).status).toBe(401);
  });

  it("answers PING with PONG", async () => {
    const { pair, publicKeyHex } = await keyPair();
    const res = await callWorker(await signedRequest(pair.privateKey, JSON.stringify({ type: 1, id: "1", token: "t" })), publicKeyHex);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ type: 1 });
  });

  it("turns away signed requests from people without the team role", async () => {
    const { pair, publicKeyHex } = await keyPair();
    const body = JSON.stringify(command("tasks", [], { user: OUTSIDER, roles: [] }));
    const res = await callWorker(await signedRequest(pair.privateKey, body), publicKeyHex);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { type: number; data: { content: string; flags: number } };
    expect(json.type).toBe(4);
    expect(json.data.flags).toBe(64);
    expect(json.data.content).toContain("Team role");
  });

  it("turns away requests from other servers", async () => {
    const { pair, publicKeyHex } = await keyPair();
    const body = JSON.stringify(command("tasks", [], { guildId: "999999999999999999" }));
    const json = (await (await callWorker(await signedRequest(pair.privateKey, body), publicKeyHex)).json()) as { data: { content: string } };
    expect(json.data.content).toContain("only works inside");
  });
});
