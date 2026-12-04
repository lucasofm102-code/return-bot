import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  createEntity,
  deleteEntity,
  getRow,
  listBatchEvents,
  listEntityEvents,
  undoEvent,
  updateEntity,
  type ChangeMeta,
} from "../src/db/changelog";
import { describeEvent } from "../src/db/describe";
import { ALEX, SAM } from "./helpers";

const meta = (batch = "b1", source: ChangeMeta["source"] = "command"): ChangeMeta => ({
  actor: ALEX,
  source,
  batchId: batch,
  at: "2026-12-04T10:00:00.000Z",
});

const task = (title: string) => ({
  title,
  status: "open",
  priority: "medium",
  created_by: ALEX,
  created_at: "2026-12-04T10:00:00.000Z",
  updated_at: "2026-12-04T10:00:00.000Z",
});

describe("change log", () => {
  it("logs a create with the stored row, including defaults", async () => {
    const { row, eventId } = await createEntity(env.DB, "task", { title: "Logo", created_by: ALEX, created_at: "x", updated_at: "x" }, meta());
    expect(row).toMatchObject({ id: 1, title: "Logo", priority: "medium", status: "open", version: 1 });
    const [event] = await listEntityEvents(env.DB, "task", row.id);
    expect(event).toMatchObject({ id: eventId, action: "create", actor: ALEX, source: "command", before: null, batchId: "b1" });
    expect(event!.after).toEqual(row);
  });

  it("logs an update with before and after", async () => {
    const { row } = await createEntity(env.DB, "task", task("Logo"), meta());
    const result = await updateEntity(env.DB, "task", row.id, { status: "done", assignee_id: SAM }, meta("b2"));
    expect(result.kind).toBe("updated");
    const events = await listEntityEvents(env.DB, "task", row.id);
    expect(events).toHaveLength(2);
    expect(events[1]!.before).toMatchObject({ status: "open", assignee_id: null, version: 1 });
    expect(events[1]!.after).toMatchObject({ status: "done", assignee_id: SAM, version: 2 });
    expect(describeEvent(events[1]!)).toContain(`status: open → done`);
    expect(describeEvent(events[1]!)).toContain(`assignee: none → <@${SAM}>`);
  });

  it("does not log an update that changes nothing", async () => {
    const { row } = await createEntity(env.DB, "task", task("Logo"), meta());
    const result = await updateEntity(env.DB, "task", row.id, { status: "open", updated_at: "later" }, meta());
    expect(result.kind).toBe("unchanged");
    expect(await listEntityEvents(env.DB, "task", row.id)).toHaveLength(1);
  });

  it("refuses columns that are not part of the entity", async () => {
    const { row } = await createEntity(env.DB, "task", task("Logo"), meta());
    await expect(updateEntity(env.DB, "task", row.id, { version: 99 }, meta())).rejects.toThrow(/not part of task/);
    await expect(createEntity(env.DB, "task", { ...task("x"), "title; DROP TABLE tasks": 1 }, meta())).rejects.toThrow();
  });

  it("logs deletes and groups events by batch", async () => {
    const a = await createEntity(env.DB, "task", task("A"), meta("batch-x"));
    await createEntity(env.DB, "task", task("B"), meta("batch-x"));
    const del = await deleteEntity(env.DB, "task", a.row.id, meta("batch-y"));
    expect(del.kind).toBe("deleted");
    expect(await getRow(env.DB, "task", a.row.id)).toBeNull();
    expect((await listBatchEvents(env.DB, "batch-x")).map((e) => e.action)).toEqual(["create", "create"]);
    expect((await listBatchEvents(env.DB, "batch-y"))[0]).toMatchObject({ action: "delete", after: null });
  });

  it("reports missing rows", async () => {
    expect((await updateEntity(env.DB, "task", 42, { status: "done" }, meta())).kind).toBe("not_found");
    expect((await deleteEntity(env.DB, "task", 42, meta())).kind).toBe("not_found");
    expect((await undoEvent(env.DB, 42, meta())).kind).toBe("not_found");
  });
});

describe("undo", () => {
  it("rolls back an update and logs the undo", async () => {
    const { row } = await createEntity(env.DB, "task", task("Logo"), meta());
    const upd = await updateEntity(env.DB, "task", row.id, { status: "done", completed_at: "2026-12-04" }, meta());
    if (upd.kind !== "updated") throw new Error("expected update");

    const result = await undoEvent(env.DB, upd.eventId, { actor: SAM, batchId: "undo-1", at: "2026-12-04T11:00:00.000Z" });
    expect(result.kind).toBe("undone");
    if (result.kind !== "undone") return;
    expect(await getRow(env.DB, "task", row.id)).toMatchObject({ status: "open", completed_at: null, version: 3 });
    expect(result.undoEvent).toMatchObject({ source: "undo", actor: SAM, undoOf: upd.eventId, action: "update" });
    expect(result.original.undoneBy).toBe(result.undoEvent.id);
    expect(describeEvent(result.undoEvent)).toContain(`undid E${upd.eventId}`);
  });

  it("undoes a create by removing the row", async () => {
    const { row, eventId } = await createEntity(env.DB, "task", task("Logo"), meta());
    const result = await undoEvent(env.DB, eventId, meta());
    expect(result.kind).toBe("undone");
    expect(await getRow(env.DB, "task", row.id)).toBeNull();
  });

  it("undoes a delete by restoring the row with the same ID", async () => {
    const { row } = await createEntity(env.DB, "task", { ...task("Logo"), assignee_id: SAM }, meta());
    const del = await deleteEntity(env.DB, "task", row.id, meta());
    if (del.kind !== "deleted") throw new Error("expected delete");
    const result = await undoEvent(env.DB, del.eventId, meta());
    expect(result.kind).toBe("undone");
    expect(await getRow(env.DB, "task", row.id)).toMatchObject({ id: row.id, title: "Logo", assignee_id: SAM });
  });

  it("refuses to undo twice", async () => {
    const { eventId } = await createEntity(env.DB, "task", task("Logo"), meta());
    const first = await undoEvent(env.DB, eventId, meta());
    const second = await undoEvent(env.DB, eventId, meta());
    expect(second).toEqual({ kind: "already_undone", undoneBy: first.kind === "undone" ? first.undoEvent.id : -1 });
  });

  it("refuses to undo when a later change touched the same row", async () => {
    const { row } = await createEntity(env.DB, "task", task("Logo"), meta());
    const first = await updateEntity(env.DB, "task", row.id, { status: "in_progress" }, meta());
    const second = await updateEntity(env.DB, "task", row.id, { status: "done" }, meta());
    if (first.kind !== "updated" || second.kind !== "updated") throw new Error("expected updates");

    const result = await undoEvent(env.DB, first.eventId, meta());
    expect(result).toMatchObject({ kind: "conflict", latestEventId: second.eventId });
    expect(await getRow(env.DB, "task", row.id)).toMatchObject({ status: "done" });
    // Undoing the latest change first, then the earlier one, works.
    expect((await undoEvent(env.DB, second.eventId, meta())).kind).toBe("undone");
    const again = await undoEvent(env.DB, first.eventId, meta());
    expect(again.kind).toBe("conflict"); // the undo itself is now the latest change
  });

  it("can undo an undo (redo)", async () => {
    const { row } = await createEntity(env.DB, "task", task("Logo"), meta());
    const upd = await updateEntity(env.DB, "task", row.id, { priority: "high" }, meta());
    if (upd.kind !== "updated") throw new Error("expected update");
    const undo = await undoEvent(env.DB, upd.eventId, meta());
    if (undo.kind !== "undone") throw new Error("expected undo");
    expect((await undoEvent(env.DB, undo.undoEvent.id, meta())).kind).toBe("undone");
    expect(await getRow(env.DB, "task", row.id)).toMatchObject({ priority: "high" });
  });

  it("works for expenses and decisions too", async () => {
    const exp = await createEntity(
      env.DB,
      "expense",
      { amount_cents: 1250, currency: "EUR", category: "Software", paid_by: ALEX, spent_on: "2026-12-01", created_by: ALEX, created_at: "x" },
      meta(),
    );
    const del = await deleteEntity(env.DB, "expense", exp.row.id, meta());
    if (del.kind !== "deleted") throw new Error("expected delete");
    expect(describeEvent((await listEntityEvents(env.DB, "expense", exp.row.id))[1]!)).toContain("12.50 EUR");
    expect((await undoEvent(env.DB, del.eventId, meta())).kind).toBe("undone");

    const dec = await createEntity(env.DB, "decision", { text: "Use Figma", created_by: ALEX, created_at: "x" }, meta());
    const rev = await updateEntity(env.DB, "decision", dec.row.id, { status: "revoked", revoked_reason: "Too pricey" }, meta());
    expect(rev.kind).toBe("updated");
  });
});
