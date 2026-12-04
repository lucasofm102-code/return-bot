/**
 * The change log. Every change to a task, expense or decision goes through these functions,
 * which write the change and its `events` row in one D1 batch (a single transaction).
 *
 * Each row carries a `version` number. Updates only apply when the version still matches what
 * was read, so the "before" stored in the log is always exactly what was replaced. That makes
 * undo safe: an event can only be undone while the row still looks the way that event left it.
 */

export type EntityName = "task" | "expense" | "decision";
export type Source = "command" | "checkin" | "vote" | "notes" | "import" | "proposal" | "undo" | "system";

interface EntitySpec {
  table: string;
  /** Every column except id and version. */
  columns: readonly string[];
}

export const ENTITIES: Record<EntityName, EntitySpec> = {
  task: {
    table: "tasks",
    columns: [
      "title",
      "description",
      "assignee_id",
      "priority",
      "status",
      "due_date",
      "blocked_by",
      "group_label",
      "created_by",
      "created_at",
      "updated_at",
      "completed_at",
    ],
  },
  expense: {
    table: "expenses",
    columns: ["amount_cents", "currency", "category", "paid_by", "note", "spent_on", "created_by", "created_at"],
  },
  decision: {
    table: "decisions",
    columns: ["text", "task_id", "status", "revoked_reason", "revoked_by", "revoked_at", "created_by", "created_at"],
  },
};

export type SqlValue = string | number | null;
export type Row = { id: number; version: number } & Record<string, SqlValue>;

export interface ChangeMeta {
  actor: string;
  source: Source;
  /** Groups the events of one user action (one #changelog message). */
  batchId: string;
  /** ISO timestamp. */
  at: string;
}

export interface EventRecord {
  id: number;
  at: string;
  actor: string;
  source: Source;
  entity: EntityName;
  entityId: number;
  action: "create" | "update" | "delete";
  before: Row | null;
  after: Row | null;
  batchId: string;
  undoOf: number | null;
  undoneBy: number | null;
}

interface EventDbRow {
  id: number;
  at: string;
  actor: string;
  source: string;
  entity: string;
  entity_id: number;
  action: string;
  before_json: string | null;
  after_json: string | null;
  batch_id: string;
  undo_of: number | null;
  undone_by: number | null;
}

const EVENT_COLUMNS = "at, actor, source, entity, entity_id, action, before_json, after_json, batch_id, undo_of";

export function newBatchId(prefix: string): string {
  return `${prefix}:${crypto.randomUUID()}`;
}

function spec(entity: EntityName): EntitySpec {
  const s = ENTITIES[entity];
  if (!s) throw new Error(`Unknown entity ${entity}`);
  return s;
}

function toSql(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" || typeof value === "string") return value;
  throw new Error(`Unsupported value for the database: ${String(value)}`);
}

function checkColumns(entity: EntityName, values: Record<string, unknown>): void {
  const allowed = new Set(spec(entity).columns);
  for (const key of Object.keys(values)) {
    if (!allowed.has(key)) throw new Error(`Column ${key} is not part of ${entity}`);
  }
}

function toEvent(row: EventDbRow): EventRecord {
  return {
    id: row.id,
    at: row.at,
    actor: row.actor,
    source: row.source as Source,
    entity: row.entity as EntityName,
    entityId: row.entity_id,
    action: row.action as EventRecord["action"],
    before: row.before_json ? (JSON.parse(row.before_json) as Row) : null,
    after: row.after_json ? (JSON.parse(row.after_json) as Row) : null,
    batchId: row.batch_id,
    undoOf: row.undo_of,
    undoneBy: row.undone_by,
  };
}

function normaliseRow(entity: EntityName, raw: Record<string, unknown>): Row {
  const row: Record<string, SqlValue> = { id: Number(raw.id), version: Number(raw.version) };
  for (const col of spec(entity).columns) row[col] = toSql(raw[col]);
  return row as Row;
}

export async function getRow(db: D1Database, entity: EntityName, id: number): Promise<Row | null> {
  const raw = await db.prepare(`SELECT * FROM ${spec(entity).table} WHERE id = ?`).bind(id).first<Record<string, unknown>>();
  return raw ? normaliseRow(entity, raw) : null;
}

/** Statement that logs an event only if the statement just before it changed exactly one row. */
function logEventIfChanged(
  db: D1Database,
  meta: ChangeMeta,
  entity: EntityName,
  entityId: number,
  action: EventRecord["action"],
  before: Row | null,
  after: Row | null,
  undoOf: number | null = null,
): D1PreparedStatement {
  return db
    .prepare(`INSERT INTO events (${EVENT_COLUMNS}) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`)
    .bind(
      meta.at,
      meta.actor,
      meta.source,
      entity,
      entityId,
      action,
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
      meta.batchId,
      undoOf,
    );
}

export interface CreateResult {
  row: Row;
  eventId: number;
}

export async function createEntity(
  db: D1Database,
  entity: EntityName,
  values: Record<string, unknown>,
  meta: ChangeMeta,
): Promise<CreateResult> {
  checkColumns(entity, values);
  const { table, columns } = spec(entity);
  const cols = columns.filter((c) => c in values);
  // The stored "after" is built by SQLite from the row exactly as inserted (defaults included).
  const rowJson = `json_object('id', t.id, 'version', t.version, ${columns.map((c) => `'${c}', t.${c}`).join(", ")})`;

  const [insert, log] = await db.batch([
    db
      .prepare(`INSERT INTO ${table} (${[...cols, "version"].join(", ")}) VALUES (${[...cols.map(() => "?"), "1"].join(", ")})`)
      .bind(...cols.map((c) => toSql(values[c]))),
    db
      .prepare(
        `INSERT INTO events (${EVENT_COLUMNS}) SELECT ?, ?, ?, ?, t.id, 'create', NULL, ${rowJson}, ?, NULL FROM ${table} t WHERE t.id = last_insert_rowid()`,
      )
      .bind(meta.at, meta.actor, meta.source, entity, meta.batchId),
  ]);
  const id = Number(insert!.meta.last_row_id);
  const row = await getRow(db, entity, id);
  if (!row) throw new Error(`Created ${entity} ${id} but could not read it back`);
  return { row, eventId: Number(log!.meta.last_row_id) };
}

export type UpdateResult =
  | { kind: "updated"; before: Row; after: Row; eventId: number }
  | { kind: "unchanged"; row: Row }
  | { kind: "not_found" };

export async function updateEntity(
  db: D1Database,
  entity: EntityName,
  id: number,
  patch: Record<string, unknown>,
  meta: ChangeMeta,
  /** Columns that should not count as a change on their own (e.g. updated_at). */
  ignoreForNoop: readonly string[] = ["updated_at"],
): Promise<UpdateResult> {
  checkColumns(entity, patch);
  const { table } = spec(entity);
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await getRow(db, entity, id);
    if (!before) return { kind: "not_found" };
    const changedCols = Object.keys(patch).filter((c) => before[c] !== toSql(patch[c]));
    if (changedCols.filter((c) => !ignoreForNoop.includes(c)).length === 0) return { kind: "unchanged", row: before };

    const after: Row = { ...before, version: before.version + 1 };
    for (const c of changedCols) after[c] = toSql(patch[c]);

    const [update, log] = await db.batch([
      db
        .prepare(`UPDATE ${table} SET ${changedCols.map((c) => `${c} = ?`).join(", ")}, version = ? WHERE id = ? AND version = ?`)
        .bind(...changedCols.map((c) => after[c] ?? null), after.version, id, before.version),
      logEventIfChanged(db, meta, entity, id, "update", before, after),
    ]);
    if (update!.meta.changes === 1) return { kind: "updated", before, after, eventId: Number(log!.meta.last_row_id) };
    // Someone changed the row between our read and write: read again and retry.
  }
  throw new Error(`Could not update ${entity} ${id}: it kept changing`);
}

export type DeleteResult = { kind: "deleted"; before: Row; eventId: number } | { kind: "not_found" };

export async function deleteEntity(db: D1Database, entity: EntityName, id: number, meta: ChangeMeta): Promise<DeleteResult> {
  const { table } = spec(entity);
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await getRow(db, entity, id);
    if (!before) return { kind: "not_found" };
    const [del, log] = await db.batch([
      db.prepare(`DELETE FROM ${table} WHERE id = ? AND version = ?`).bind(id, before.version),
      logEventIfChanged(db, meta, entity, id, "delete", before, null),
    ]);
    if (del!.meta.changes === 1) return { kind: "deleted", before, eventId: Number(log!.meta.last_row_id) };
  }
  throw new Error(`Could not delete ${entity} ${id}: it kept changing`);
}

export type UndoResult =
  | { kind: "undone"; original: EventRecord; undoEvent: EventRecord }
  | { kind: "not_found" }
  | { kind: "already_undone"; undoneBy: number }
  | { kind: "conflict"; original: EventRecord; latestEventId: number | null };

/**
 * Reverses one event: a create is deleted, an update is rolled back, a delete is restored
 * (with the same ID). The reversal is itself logged (source "undo") and can be undone too.
 */
export async function undoEvent(db: D1Database, eventId: number, meta: Omit<ChangeMeta, "source">): Promise<UndoResult> {
  const original = await getEvent(db, eventId);
  if (!original) return { kind: "not_found" };
  if (original.undoneBy !== null) return { kind: "already_undone", undoneBy: original.undoneBy };

  const entity = original.entity;
  const { table, columns } = spec(entity);
  const undoMeta: ChangeMeta = { ...meta, source: "undo" };
  const current = await getRow(db, entity, original.entityId);
  const conflict = async (): Promise<UndoResult> => ({
    kind: "conflict",
    original,
    latestEventId: await latestEventId(db, entity, original.entityId),
  });

  const markUndone = db
    .prepare("UPDATE events SET undone_by = last_insert_rowid() WHERE id = ? AND undone_by IS NULL AND changes() = 1")
    .bind(original.id);

  let statements: D1PreparedStatement[];
  if (original.action === "delete") {
    if (current || !original.before) return conflict();
    const restored: Row = { ...original.before, version: original.before.version + 1 };
    statements = [
      db
        .prepare(`INSERT OR IGNORE INTO ${table} (id, ${columns.join(", ")}, version) VALUES (?, ${columns.map(() => "?").join(", ")}, ?)`)
        .bind(restored.id, ...columns.map((c) => restored[c] ?? null), restored.version),
      logEventIfChanged(db, undoMeta, entity, original.entityId, "create", null, restored, original.id),
      markUndone,
    ];
  } else {
    if (!current || !original.after || current.version !== original.after.version) return conflict();
    if (original.action === "create") {
      statements = [
        db.prepare(`DELETE FROM ${table} WHERE id = ? AND version = ?`).bind(current.id, current.version),
        logEventIfChanged(db, undoMeta, entity, original.entityId, "delete", current, null, original.id),
        markUndone,
      ];
    } else {
      if (!original.before) return conflict();
      const restored: Row = { ...current, version: current.version + 1 };
      for (const c of columns) restored[c] = original.before[c] ?? null;
      statements = [
        db
          .prepare(`UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(", ")}, version = ? WHERE id = ? AND version = ?`)
          .bind(...columns.map((c) => restored[c] ?? null), restored.version, current.id, current.version),
        logEventIfChanged(db, undoMeta, entity, original.entityId, "update", current, restored, original.id),
        markUndone,
      ];
    }
  }

  const [, log] = await db.batch(statements);
  if (log!.meta.changes !== 1) return conflict();
  const undo = await getEvent(db, Number(log!.meta.last_row_id));
  if (!undo) throw new Error("Undo was written but could not be read back");
  return { kind: "undone", original: { ...original, undoneBy: undo.id }, undoEvent: undo };
}

export async function getEvent(db: D1Database, id: number): Promise<EventRecord | null> {
  const row = await db.prepare("SELECT * FROM events WHERE id = ?").bind(id).first<EventDbRow>();
  return row ? toEvent(row) : null;
}

export async function latestEventId(db: D1Database, entity: EntityName, entityId: number): Promise<number | null> {
  const row = await db
    .prepare("SELECT id FROM events WHERE entity = ? AND entity_id = ? ORDER BY id DESC LIMIT 1")
    .bind(entity, entityId)
    .first<{ id: number }>();
  return row?.id ?? null;
}

export async function listEntityEvents(db: D1Database, entity: EntityName, entityId: number, limit = 50): Promise<EventRecord[]> {
  const { results } = await db
    .prepare("SELECT * FROM events WHERE entity = ? AND entity_id = ? ORDER BY id DESC LIMIT ?")
    .bind(entity, entityId, limit)
    .all<EventDbRow>();
  return results.map(toEvent).reverse();
}

export async function listBatchEvents(db: D1Database, batchId: string): Promise<EventRecord[]> {
  const { results } = await db.prepare("SELECT * FROM events WHERE batch_id = ? ORDER BY id").bind(batchId).all<EventDbRow>();
  return results.map(toEvent);
}

export async function listEventsSince(db: D1Database, sinceIso: string, untilIso?: string): Promise<EventRecord[]> {
  const { results } = await db
    .prepare("SELECT * FROM events WHERE at >= ? AND at < ? ORDER BY id")
    .bind(sinceIso, untilIso ?? "9999")
    .all<EventDbRow>();
  return results.map(toEvent);
}
