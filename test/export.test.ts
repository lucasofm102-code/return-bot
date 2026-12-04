import { describe, expect, it } from "vitest";
import { addDecision } from "../src/decisions/model";
import { csvField, exportTables, listTables, MAX_FILES_PER_MESSAGE, MAX_MESSAGE_BYTES, packFiles, toCsv } from "../src/export";
import { handleInteraction } from "../src/router";
import { addTask } from "../src/tasks/model";
import { ALEX, backgroundCollector, command, makeDeps, seedMembers, sub, type TestDeps } from "./helpers";

const meta = { actor: ALEX, source: "command" as const, batchId: "seed", at: "2026-12-01T09:00:00.000Z" };

describe("CSV", () => {
  it.each([
    [null, ""],
    [undefined, ""],
    [42, "42"],
    [-3, "-3"],
    ["plain", "plain"],
    ["a,b", '"a,b"'],
    ['she said "hi"', '"she said ""hi"""'],
    ["two\nlines", '"two\nlines"'],
    ["=SUM(A1:A3)", "'=SUM(A1:A3)"],
    ["+1 555", "'+1 555"],
    ["-cmd", "'-cmd"],
    ["@here", "'@here"],
    ['=HYPERLINK("x")', `"'=HYPERLINK(""x"")"`],
  ])("csvField(%j) → %s", (value, expected) => {
    expect(csvField(value)).toBe(expected);
  });

  it("writes a header and CRLF rows", () => {
    expect(toCsv(["id", "title"], [{ id: 1, title: "Logo" }, { id: 2, title: "Pitch, deck" }])).toBe('id,title\r\n1,Logo\r\n2,"Pitch, deck"\r\n');
  });
});

describe("packFiles", () => {
  const file = (name: string, bytes: number) => ({ name, data: "x".repeat(bytes) });

  it("puts at most 10 files in a message", () => {
    const files = Array.from({ length: 23 }, (_, i) => file(`t${i}.csv`, 10));
    const { messages, tooLarge } = packFiles(files);
    expect(messages.map((m) => m.length)).toEqual([MAX_FILES_PER_MESSAGE, MAX_FILES_PER_MESSAGE, 3]);
    expect(tooLarge).toEqual([]);
  });

  it("starts a new message before the upload limit and leaves out files that can never fit", () => {
    const half = Math.floor(MAX_MESSAGE_BYTES / 2) + 1;
    const { messages, tooLarge } = packFiles([file("a.csv", half), file("b.csv", half), file("huge.csv", MAX_MESSAGE_BYTES + 1), file("c.csv", 5)]);
    expect(messages.map((m) => m.map((f) => f.name))).toEqual([["a.csv"], ["b.csv", "c.csv"]]);
    expect(tooLarge).toEqual(["huge.csv"]);
  });
});

describe("exporting the database", () => {
  async function run(deps: TestDeps, interaction: ReturnType<typeof command>) {
    const bg = backgroundCollector();
    const res = (await handleInteraction(interaction, deps, bg.waitUntil)) as any;
    await bg.flush();
    return res;
  }

  it("lists every table of the bot and none of D1's own", async () => {
    const deps = makeDeps();
    const tables = await listTables(deps.db);
    expect(tables).toEqual(
      expect.arrayContaining(["checkins", "decisions", "events", "expenses", "job_runs", "members", "notes", "polls", "proposals", "reports", "settings", "tasks", "votes"]),
    );
    expect(tables.some((t) => t.startsWith("sqlite_") || t.startsWith("_cf_") || t === "d1_migrations")).toBe(false);
  });

  it("exports rows with every column, including ones that are empty", async () => {
    const deps = makeDeps();
    await seedMembers(deps);
    await addTask(deps.db, { title: "=cmd|' /C calc'!A0" }, meta);
    await addDecision(deps.db, { text: "Blue logo, final", taskId: 1 }, meta);
    const files = await exportTables(deps.db);
    const tasks = files.find((f) => f.name === "tasks.csv")!;
    const [header, row] = String(tasks.data).split("\r\n");
    expect(header!.split(",")).toEqual(expect.arrayContaining(["id", "title", "status", "assignee_id", "due_date", "version"]));
    expect(row).toMatch(/^1,'=cmd\|' \/C calc'!A0,/);
    expect(String(files.find((f) => f.name === "decisions.csv")!.data)).toContain('"Blue logo, final"');
    expect(String(files.find((f) => f.name === "notes.csv")!.data)).toBe(
      "id,filename,format,uploaded_by,transcript,status,summary_json,created_at,processed_at\r\n",
    );
  });

  it("/admin export sends the CSV files privately", async () => {
    const deps = makeDeps();
    await seedMembers(deps);
    await addTask(deps.db, { title: "Logo" }, meta);
    const res = await run(deps, command("admin", [sub("export")]));
    expect(res).toEqual({ type: 5, data: { flags: 64 } });
    const edits = deps.fakeDiscord.originalEdits();
    const followups = deps.fakeDiscord.find("POST", /^\/webhooks\//).map((r) => r.body);
    const sent = [...edits, ...followups];
    const tables = (await listTables(deps.db)).length;
    expect(edits[0].content).toMatch(new RegExp(`^Export of ${tables} tables as CSV`));
    expect(sent.flatMap((b) => b.files)).toHaveLength(tables);
    expect(followups.every((b) => b.flags === 64)).toBe(true);
    const names = sent.flatMap((b) => b.attachments.map((a: any) => a.filename));
    expect(names).toContain("tasks.csv");
    expect(sent.flatMap((b) => b.fileContents).some((c: string) => c.includes("Logo"))).toBe(true);
  });
});
