/**
 * /admin export: every table as a CSV file. Discord allows 10 files per message, so the files
 * are spread over as many messages as needed, keeping each message under the upload limit.
 */
import type { Deps } from "./deps";
import type { FileAttachment } from "./discord/api";

/** Discord's upload limit for bots is 10 MiB per message; stay below it. */
export const MAX_MESSAGE_BYTES = 9_000_000;
export const MAX_FILES_PER_MESSAGE = 10;

/**
 * One CSV field (RFC 4180). Text that a spreadsheet would run as a formula (=, +, -, @) gets
 * a leading apostrophe so opening the file can't run anything.
 */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = typeof value === "string" ? value : String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(columns: string[], rows: Array<Record<string, unknown>>): string {
  const lines = [columns.map(csvField).join(",")];
  for (const row of rows) lines.push(columns.map((c) => csvField(row[c])).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

/** The bot's tables (not D1's or wrangler's own bookkeeping). */
export async function listTables(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name != 'd1_migrations' ORDER BY name",
    )
    .all<{ name: string }>();
  return results.map((r) => r.name);
}

export async function exportTables(db: D1Database): Promise<FileAttachment[]> {
  const files: FileAttachment[] = [];
  for (const table of await listTables(db)) {
    if (!/^[a-z_]+$/.test(table)) continue;
    const { results } = await db.prepare(`SELECT * FROM ${table}`).all<Record<string, unknown>>();
    const columns = (await db.prepare(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`).all<{ name: string }>()).results.map((c) => c.name);
    files.push({ name: `${table}.csv`, data: toCsv(columns, results), contentType: "text/csv" });
  }
  return files;
}

const size = (f: FileAttachment) => (typeof f.data === "string" ? new TextEncoder().encode(f.data).length : f.data.byteLength);

/** Groups files into messages of at most 10 files and MAX_MESSAGE_BYTES. Too-large files are returned separately. */
export function packFiles(files: FileAttachment[]): { messages: FileAttachment[][]; tooLarge: string[] } {
  const messages: FileAttachment[][] = [];
  const tooLarge: string[] = [];
  let current: FileAttachment[] = [];
  let bytes = 0;
  for (const f of files) {
    const n = size(f);
    if (n > MAX_MESSAGE_BYTES) {
      tooLarge.push(f.name);
      continue;
    }
    if (current.length === MAX_FILES_PER_MESSAGE || bytes + n > MAX_MESSAGE_BYTES) {
      messages.push(current);
      current = [];
      bytes = 0;
    }
    current.push(f);
    bytes += n;
  }
  if (current.length) messages.push(current);
  return { messages, tooLarge };
}

export async function exportForDiscord(deps: Deps): Promise<{ messages: FileAttachment[][]; tooLarge: string[]; tables: number }> {
  const files = await exportTables(deps.db);
  return { ...packFiles(files), tables: files.length };
}
