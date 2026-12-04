/** The notes table: uploaded transcripts (saved before Claude sees them) and Claude's notes. */
import type { Skipped } from "../checkin/store";
import type { TranscriptFormat } from "./transcript";

export type NoteStatus = "pending" | "done" | "refused" | "failed";

export interface NoteSummary {
  title: string;
  summary: string;
  topics: Array<{ topic: string; points: string[] }>;
  openQuestions: string[];
  proposalIds: number[];
  skipped: Skipped[];
  /** Set when Claude refused or the reply couldn't be used. */
  failure?: { reason: string; detail?: string };
}

export interface NoteRow {
  id: number;
  filename: string;
  format: TranscriptFormat;
  uploadedBy: string;
  transcript: string;
  status: NoteStatus;
  summary: NoteSummary | null;
  createdAt: string;
  processedAt: string | null;
}

function rowToNote(r: Record<string, unknown>): NoteRow {
  return {
    id: Number(r.id),
    filename: String(r.filename),
    format: r.format as TranscriptFormat,
    uploadedBy: String(r.uploaded_by),
    transcript: String(r.transcript),
    status: r.status as NoteStatus,
    summary: r.summary_json ? (JSON.parse(String(r.summary_json)) as NoteSummary) : null,
    createdAt: String(r.created_at),
    processedAt: (r.processed_at as string | null) ?? null,
  };
}

export async function insertNote(
  db: D1Database,
  input: { filename: string; format: TranscriptFormat; uploadedBy: string; transcript: string; at: string },
): Promise<number> {
  const row = await db
    .prepare("INSERT INTO notes (filename, format, uploaded_by, transcript, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?) RETURNING id")
    .bind(input.filename, input.format, input.uploadedBy, input.transcript, input.at)
    .first<{ id: number }>();
  if (!row) throw new Error("Saving the transcript failed");
  return row.id;
}

export async function getNote(db: D1Database, id: number): Promise<NoteRow | null> {
  const row = await db.prepare("SELECT * FROM notes WHERE id = ?").bind(id).first<Record<string, unknown>>();
  return row ? rowToNote(row) : null;
}

export async function finishNote(db: D1Database, id: number, status: Exclude<NoteStatus, "pending">, summary: NoteSummary, at: string): Promise<boolean> {
  const res = await db
    .prepare("UPDATE notes SET status = ?, summary_json = ?, processed_at = ? WHERE id = ? AND status = 'pending'")
    .bind(status, JSON.stringify(summary), at, id)
    .run();
  return res.meta.changes === 1;
}

/** Processed notes since a time, oldest first (without the transcripts). */
export async function listNotesSince(db: D1Database, sinceIso: string): Promise<Array<Omit<NoteRow, "transcript">>> {
  const { results } = await db
    .prepare(
      "SELECT id, filename, format, uploaded_by, '' AS transcript, status, summary_json, created_at, processed_at FROM notes WHERE status = 'done' AND created_at >= ? ORDER BY created_at, id",
    )
    .bind(sinceIso)
    .all<Record<string, unknown>>();
  return results.map(rowToNote);
}
