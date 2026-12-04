/**
 * Discord signs every interaction request with Ed25519. We check the signature with
 * Web Crypto before reading anything else, and reject the request (401) if it fails.
 */

const encoder = new TextEncoder();
const keyCache = new Map<string, Promise<CryptoKey>>();

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function importPublicKey(publicKeyHex: string): Promise<CryptoKey> {
  let key = keyCache.get(publicKeyHex);
  if (!key) {
    const bytes = hexToBytes(publicKeyHex);
    if (!bytes || bytes.length !== 32) return Promise.reject(new Error("DISCORD_PUBLIC_KEY is not a 32-byte hex key"));
    key = crypto.subtle.importKey("raw", bytes, { name: "Ed25519" }, false, ["verify"]);
    key.catch(() => keyCache.delete(publicKeyHex));
    keyCache.set(publicKeyHex, key);
  }
  return key;
}

export type VerifyResult = { ok: true; body: string } | { ok: false; reason: string };

/** Reads the request body and checks Discord's signature over timestamp + body. */
export async function verifyDiscordRequest(request: Request, publicKeyHex: string): Promise<VerifyResult> {
  const signatureHex = request.headers.get("X-Signature-Ed25519");
  const timestamp = request.headers.get("X-Signature-Timestamp");
  if (!signatureHex || !timestamp) return { ok: false, reason: "missing signature headers" };

  const signature = hexToBytes(signatureHex);
  if (!signature || signature.length !== 64) return { ok: false, reason: "malformed signature" };

  const body = await request.text();
  try {
    const key = await importPublicKey(publicKeyHex);
    const valid = await crypto.subtle.verify("Ed25519", key, signature, encoder.encode(timestamp + body));
    return valid ? { ok: true, body } : { ok: false, reason: "bad signature" };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "verification error" };
  }
}
