/** Key/value settings: channel IDs, task board message IDs and similar bot bookkeeping. */

export const CHANNELS = ["check-in", "tasks", "weekly", "decisions", "expenses", "notes", "changelog"] as const;
export type ChannelName = (typeof CHANNELS)[number];

export const channelKey = (name: ChannelName) => `channel:${name}`;

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function setSetting(db: D1Database, key: string, value: string, now = new Date()): Promise<void> {
  await db
    .prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(key, value, now.toISOString())
    .run();
}

export async function getChannelId(db: D1Database, name: ChannelName): Promise<string | null> {
  return getSetting(db, channelKey(name));
}

export async function getJsonSetting<T>(db: D1Database, key: string, fallback: T): Promise<T> {
  const raw = await getSetting(db, key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
