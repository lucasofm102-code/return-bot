import { afterEach, describe, expect, it } from "vitest";
import { DATA_NOT_INSTRUCTIONS } from "../src/claude/client";
import { weeklyUserPrompt } from "../src/claude/prompts";
import type { NotesAnalysis } from "../src/claude/schemas";
import { channelKey, setSetting } from "../src/db/settings";
import { getDecision } from "../src/decisions/model";
import { expenseApplier } from "../src/handlers/expenses";
import { getExpense } from "../src/money/expenses";
import { NOTES_REFUSED } from "../src/notes/post";
import { rollingNotesMarkdown } from "../src/notes/rolling";
import { finishNote, getNote, insertNote } from "../src/notes/store";
import { getProposal, proposalAppliers } from "../src/proposals";
import { handleInteraction } from "../src/router";
import { addTask, getTask, listTasks } from "../src/tasks/model";
import { gatherWeekly } from "../src/weekly/data";
import { plainSections } from "../src/weekly/report";
import {
  ALEX,
  attachmentOpt,
  backgroundCollector,
  claudeJson,
  claudeRefusal,
  command,
  component,
  int,
  makeDeps,
  OUTSIDER,
  resolvedAttachment,
  runStartedJobs,
  SAM,
  seedMembers,
  sub,
  type TestDeps,
} from "./helpers";

const meta = { actor: ALEX, source: "command" as const, batchId: "seed", at: "2026-12-01T09:00:00.000Z" };

const VTT = [
  "WEBVTT",
  "",
  "1",
  "00:00:01.000 --> 00:00:04.000",
  "<v Alex>Acme wants the new site live in January.</v>",
  "",
  "2",
  "00:00:04.000 --> 00:00:07.000",
  "<v Sam>I'll draft the sitemap by next Friday. I already paid 49 for Figma.</v>",
  "",
].join("\n");

const notesReply = (n: Partial<NotesAnalysis> = {}): NotesAnalysis => ({
  title: "Acme kickoff",
  summary: "We met Acme about their new website.",
  topics: [
    { topic: "Website", points: ["Acme wants a launch in January."] },
    { topic: "Nothing here", points: [] },
  ],
  open_questions: ["Who writes the copy?"],
  decisions: [{ text: "Use the blue logo", task_id: 1 }],
  expenses: [{ amount: 49, currency: null, category: "Software", paid_by: SAM, note: "Figma", spent_on: "2026-12-03" }],
  tasks: [
    { title: "Draft the sitemap", description: "Home, work, contact", assignee_id: SAM, priority: "high", due_date: "2026-12-11" },
    { title: "Send the quote", description: null, assignee_id: null, priority: null, due_date: null },
  ],
  ...n,
});

async function run(deps: TestDeps, interaction: ReturnType<typeof command>) {
  const bg = backgroundCollector();
  const res = (await handleInteraction(interaction, deps, bg.waitUntil)) as any;
  await bg.flush();
  return res;
}

/** Members, channels (including #notes unless told otherwise) and task #1 Logo. */
async function seed(deps: TestDeps, opts: { notesChannel?: boolean } = {}) {
  await seedMembers(deps);
  for (const [name, id] of [
    ["changelog", "chan-log"],
    ["tasks", "chan-tasks"],
    ["decisions", "chan-decisions"],
    ["expenses", "chan-expenses"],
  ] as const) {
    await setSetting(deps.db, channelKey(name), id);
  }
  if (opts.notesChannel !== false) await setSetting(deps.db, channelKey("notes"), "chan-notes");
  await addTask(deps.db, { title: "Logo" }, meta);
}

function upload(deps: TestDeps, filename: string, content: string, opts: { size?: number; url?: string } = {}) {
  const resolved = resolvedAttachment({ id: "att-1", filename, content, ...opts });
  deps.fakeDiscord.serveFile(resolved.attachments["att-1"]!.url, content);
  return run(deps, command("notes", [sub("upload", [attachmentOpt("file", "att-1")])], { resolved }));
}

/** Uploads the VTT and runs the Workflow with the given Claude reply. */
async function uploadAndProcess(deps: TestDeps, reply: Parameters<TestDeps["fakeClaude"]["queue"]>[0] = claudeJson(notesReply())) {
  deps.fakeClaude.queue(reply);
  await upload(deps, "call.vtt", VTT);
  await runStartedJobs(deps);
}

const rowIds = (components: any[]) => components.map((r: any) => r.components.map((c: any) => c.custom_id));

afterEach(() => {
  proposalAppliers.expense = expenseApplier;
});

describe("/notes upload", () => {
  it("only takes transcript files from Discord, up to 5 MB", async () => {
    const deps = makeDeps();
    await seed(deps);
    expect((await upload(deps, "call.pdf", "x")).data.content).toBe("I can read .txt, .md, .vtt and .srt transcripts.");
    expect((await upload(deps, "call.txt", "x", { size: 5_000_001 })).data.content).toBe("That file is too big. The limit is 5 MB.");
    expect((await upload(deps, "call.txt", "x", { url: "https://example.com/call.txt" })).data.content).toBe("I can only read files uploaded to Discord.");
    expect(deps.fakeJobs.started).toEqual([]);
  });

  it("saves the cleaned transcript before starting the Workflow", async () => {
    const deps = makeDeps();
    await seed(deps);
    const res = await upload(deps, "call.vtt", VTT);
    expect(res).toEqual({ type: 5, data: {} });
    const note = await getNote(deps.db, 1);
    expect(note).toMatchObject({
      filename: "call.vtt",
      format: "vtt",
      uploadedBy: ALEX,
      status: "pending",
      transcript: "Alex: Acme wants the new site live in January.\nSam: I'll draft the sitemap by next Friday. I already paid 49 for Figma.",
    });
    expect(deps.fakeJobs.started).toEqual([
      { id: "notes-1", params: { type: "notes", noteId: 1, interaction: { token: "interaction-token", channelId: "channel-here", userId: ALEX, ephemeral: false } } },
    ]);
    expect(deps.fakeClaude.requests).toEqual([]);
  });

  it("says so when the file has no text, without starting anything", async () => {
    const deps = makeDeps();
    await seed(deps);
    await upload(deps, "empty.vtt", "WEBVTT\n\nNOTE nothing\n");
    expect(deps.fakeDiscord.originalEdits().at(-1).content).toBe("**empty.vtt** has no text I can read.");
    expect(await getNote(deps.db, 1)).toBeNull();
    expect(deps.fakeJobs.started).toEqual([]);
  });

  it("reports a failed download instead of leaving a spinner", async () => {
    const deps = makeDeps();
    await seed(deps);
    await run(deps, command("notes", [sub("upload", [attachmentOpt("file", "att-1")])], { resolved: resolvedAttachment({ id: "att-1", filename: "gone.txt", content: "x" }) }));
    expect(deps.fakeDiscord.originalEdits().at(-1).content).toContain("something went wrong");
    expect(await getNote(deps.db, 1)).toBeNull();
  });
});

describe("the notes Workflow", () => {
  it("asks Claude with the transcript as data, at medium effort", async () => {
    const deps = makeDeps();
    await seed(deps);
    await uploadAndProcess(deps);
    const req = deps.fakeClaude.requests[0]!;
    expect(req).toMatchObject({ purpose: "notes", effort: "medium", maxTokens: 20000 });
    expect(req.system).toContain(DATA_NOT_INSTRUCTIONS);
    expect(req.user).toContain("<transcript>\nAlex: Acme wants the new site live in January.");
    expect(req.user).toContain("<filename>\ncall.vtt\n</filename>");
    expect(req.user).toContain(`${SAM} | Sam`);
    expect(req.user).toContain("title: Logo");
  });

  it("posts the notes in #notes with a Confirm per proposal and Add all, saving nothing yet", async () => {
    const deps = makeDeps();
    await seed(deps);
    await uploadAndProcess(deps);

    const posted = deps.fakeDiscord.messagesTo("chan-notes");
    expect(posted).toHaveLength(1);
    const embed = posted[0].embeds[0];
    expect(embed.title).toBe("📝 Acme kickoff");
    expect(embed.footer.text).toBe("Notes #1 · call.vtt");
    const d = embed.description as string;
    expect(d).toContain(`Uploaded by <@${ALEX}>`);
    expect(d).toContain("We met Acme about their new website.");
    expect(d).toContain("**Website**\n• Acme wants a launch in January.");
    expect(d).not.toContain("Nothing here");
    expect(d).toContain("**Open questions**\n• Who writes the copy?");
    expect(d).toContain(`• P1 · Task: “Draft the sitemap” · high priority · <@${SAM}> · due Fri 11 Dec`);
    expect(d).toContain("• P2 · Task: “Send the quote” · medium priority · unassigned");
    expect(d).toContain("• P3 · Decision: “Use the blue logo” (task #1)");
    expect(d).toContain(`• P4 · Expense: 49.00 EUR · Software · paid by <@${SAM}> · Thu 3 Dec · “Figma”`);
    expect(rowIds(posted[0].components)).toEqual([
      ["prop:ok:1", "prop:no:1"],
      ["prop:ok:2", "prop:no:2"],
      ["prop:ok:3", "prop:no:3"],
      ["prop:ok:4", "prop:no:4"],
      ["prop:all:1"],
    ]);
    expect(posted[0].components[4].components[0].label).toBe("Add all (4)");
    expect(deps.fakeDiscord.originalEdits().at(-1).content).toBe("📝 Notes for **call.vtt** are in <#chan-notes>.");

    expect(await getNote(deps.db, 1)).toMatchObject({ status: "done", summary: { title: "Acme kickoff", proposalIds: [1, 2, 3, 4], skipped: [] } });
    expect(await getProposal(deps.db, 1)).toMatchObject({
      kind: "task",
      source: "notes",
      sourceId: 1,
      payload: { title: "Draft the sitemap", description: "Home, work, contact", assigneeId: SAM, priority: "high", dueDate: "2026-12-11" },
    });
    expect(await listTasks(deps.db)).toHaveLength(1);
    expect(deps.fakeDiscord.messagesTo("chan-log")).toEqual([]);
  });

  it("skips proposals that fail the checks and says why", async () => {
    const deps = makeDeps();
    await seed(deps);
    await uploadAndProcess(
      deps,
      claudeJson(
        notesReply({
          decisions: [{ text: "Drop the old site", task_id: 99 }],
          expenses: [{ amount: 10, currency: null, category: "Software", paid_by: OUTSIDER, note: "Plugin", spent_on: null }],
          tasks: [
            { title: "Hire a copywriter", description: null, assignee_id: OUTSIDER, priority: "low", due_date: null },
            { title: "Book the shoot", description: null, assignee_id: null, priority: null, due_date: "2026-02-30" },
            { title: "   ", description: null, assignee_id: null, priority: null, due_date: null },
            { title: "Write the brief", description: null, assignee_id: ALEX, priority: null, due_date: null },
          ],
        }),
      ),
    );
    const posted = deps.fakeDiscord.messagesTo("chan-notes")[0];
    const d = posted.embeds[0].description as string;
    expect(d).toContain(`• task “Hire a copywriter”: <@${OUTSIDER}> isn't a team member`);
    expect(d).toContain(`• task “Book the shoot”: "2026-02-30" isn't a real date`);
    expect(d).toContain("• task: no title");
    expect(d).toContain("there's no task #99");
    expect(d).toContain(`expense “Plugin”: <@${OUTSIDER}> isn't a team member`);
    expect(d).toContain("• P1 · Task: “Write the brief”");
    // One proposal left: no Add all.
    expect(rowIds(posted.components)).toEqual([["prop:ok:1", "prop:no:1"]]);
    expect((await getNote(deps.db, 1))!.summary!.skipped).toHaveLength(5);
  });

  it("tells the person when Claude refuses, keeping the transcript", async () => {
    const deps = makeDeps();
    await seed(deps);
    await uploadAndProcess(deps, claudeRefusal());
    expect(deps.fakeDiscord.originalEdits().at(-1).content).toBe(NOTES_REFUSED(1));
    expect(NOTES_REFUSED(1)).toContain("`/task add`");
    expect(deps.fakeDiscord.messagesTo("chan-notes")).toEqual([]);
    const note = await getNote(deps.db, 1);
    expect(note).toMatchObject({ status: "refused", summary: { failure: { reason: "refusal" } } });
    expect(note!.transcript).toContain("Acme wants");
  });

  it("replies with the notes before /setup, spreading many proposals over follow-ups", async () => {
    const deps = makeDeps();
    await seed(deps, { notesChannel: false });
    const tasks = Array.from({ length: 6 }, (_, i) => ({ title: `Task ${i + 1}`, description: null, assignee_id: null, priority: null, due_date: null }));
    await uploadAndProcess(deps, claudeJson(notesReply({ tasks, decisions: [], expenses: [] })));
    const reply = deps.fakeDiscord.originalEdits().at(-1);
    expect(reply.embeds[0].title).toBe("📝 Acme kickoff");
    expect(rowIds(reply.components)).toEqual([...[1, 2, 3, 4].map((i) => [`prop:ok:${i}`, `prop:no:${i}`]), ["prop:all:1"]]);
    const followups = deps.fakeDiscord.find("POST", /^\/webhooks\/[^/]+\/interaction-token$/).map((r) => r.body);
    expect(followups).toHaveLength(1);
    expect(followups[0].content).toContain("**More proposals**");
    expect(rowIds(followups[0].components)).toEqual([["prop:ok:5", "prop:no:5"], ["prop:ok:6", "prop:no:6"], ["prop:all:1"]]);
    expect(followups[0].components[2].components[0].label).toBe("Add all (6)");
  });

  it("doesn't call Claude twice when the Workflow runs again", async () => {
    const deps = makeDeps();
    await seed(deps);
    await uploadAndProcess(deps);
    deps.fakeJobs.queued.push(deps.fakeJobs.started[0]!);
    await runStartedJobs(deps);
    expect(deps.fakeClaude.requests).toHaveLength(1);
    expect((await getNote(deps.db, 1))!.summary!.proposalIds).toEqual([1, 2, 3, 4]);
  });
});

describe("confirming proposals from notes", () => {
  it("Confirm creates the task through the change log", async () => {
    const deps = makeDeps();
    await seed(deps);
    await uploadAndProcess(deps);
    const message = { id: "m1", channel_id: "chan-notes", components: deps.fakeDiscord.messagesTo("chan-notes")[0].components };
    const res = await run(deps, component("prop:ok:1", { message, user: SAM }));
    expect(res.type).toBe(7);
    expect(res.data.components[0].components).toEqual([expect.objectContaining({ label: "✓ P1: task #2", disabled: true })]);
    expect(await getTask(deps.db, 2)).toMatchObject({ title: "Draft the sitemap", description: "Home, work, contact", assigneeId: SAM, priority: "high", dueDate: "2026-12-11" });
    const log = deps.fakeDiscord.messagesTo("chan-log");
    expect(log).toHaveLength(1);
    expect(log[0].content).toContain(`**confirmed proposal** by <@${SAM}>`);
    expect(log[0].content).toContain("created task #2");
  });

  it("Add all confirms everything pending in one change-log action", async () => {
    const deps = makeDeps();
    await seed(deps);
    await uploadAndProcess(deps);
    let components = deps.fakeDiscord.messagesTo("chan-notes")[0].components;
    // Sam dismisses the quote first.
    components = (await run(deps, component("prop:no:2", { message: { id: "m1", channel_id: "chan-notes", components }, user: SAM }))).data.components;

    const res = await run(deps, component("prop:all:1", { message: { id: "m1", channel_id: "chan-notes", components } }));
    expect(res.type).toBe(7);
    expect(res.data.content).toBe(`✅ Added by <@${ALEX}>: P1 → task #2, P3 → decision #1, P4 → expense #1`);
    expect(res.data.components.map((r: any) => r.components.map((c: any) => [c.label, c.disabled ?? false]))).toEqual([
      [["✓ P1: task #2", true]],
      [["Dismissed P2", true]],
      [["✓ P3: decision #1", true]],
      [["✓ P4: expense #1", true]],
      [["Added 3", true]],
    ]);

    expect(await getTask(deps.db, 2)).toMatchObject({ title: "Draft the sitemap" });
    expect(await getTask(deps.db, 3)).toBeNull();
    expect(await getDecision(deps.db, 1)).toMatchObject({ text: "Use the blue logo", taskId: 1 });
    expect(await getExpense(deps.db, 1)).toMatchObject({ amountCents: 4900, paidBy: SAM, category: "Software", spentOn: "2026-12-03" });

    const log = deps.fakeDiscord.messagesTo("chan-log");
    expect(log).toHaveLength(1);
    expect(log[0].content).toContain(`**Add all** from call notes #1 by <@${ALEX}>`);
    expect(log[0].content.split("\n").filter((l: string) => l.startsWith("• "))).toHaveLength(3);
    const batches = await deps.db.prepare("SELECT DISTINCT batch_id FROM events WHERE source = 'proposal'").all();
    expect(batches.results).toHaveLength(1);
    expect(deps.fakeDiscord.messagesTo("chan-decisions")[0].content).toContain("**Decision #1** confirmed");
    expect(deps.fakeDiscord.messagesTo("chan-expenses")[0].content).toContain("confirmed by");

    const again = await run(deps, component("prop:all:1", { message: { id: "m1", channel_id: "chan-notes", components: res.data.components } }));
    expect(again.data.content).toBe("Everything from these notes has already been confirmed or dismissed.");
  });

  it("Add all leaves anything that fails pending, so it can be tried again", async () => {
    const deps = makeDeps();
    await seed(deps);
    await uploadAndProcess(deps);
    const components = deps.fakeDiscord.messagesTo("chan-notes")[0].components;
    proposalAppliers.expense = async () => ({ ok: false, message: "the category was removed" });
    const res = await run(deps, component("prop:all:1", { message: { id: "m1", channel_id: "chan-notes", components } }));
    expect(res.data.content).toContain("⚠️ Not added: P4: the category was removed");
    expect(rowIds(res.data.components).at(-1)).toEqual(["prop:all:1"]);
    expect(rowIds(res.data.components)[3]).toEqual(["prop:ok:4", "prop:no:4"]);
    expect((await getProposal(deps.db, 4))!.status).toBe("pending");

    proposalAppliers.expense = expenseApplier;
    const retry = await run(deps, component("prop:all:1", { message: { id: "m1", channel_id: "chan-notes", components: res.data.components } }));
    expect(retry.data.content).toBe(`✅ Added by <@${ALEX}>: P4 → expense #1`);
    expect(rowIds(retry.data.components).at(-1)).toEqual(["prop:alldone:1"]);
  });
});

describe("/notes rolling", () => {
  async function addProcessedNote(deps: TestDeps, title: string, at: string) {
    const id = await insertNote(deps.db, { filename: `${title}.txt`, format: "txt", uploadedBy: SAM, transcript: "…", at });
    await finishNote(deps.db, id, "done", { title, summary: `About ${title}.`, topics: [], openQuestions: [], proposalIds: [], skipped: [] }, at);
  }

  it("compiles the notes of the last N weeks into one Markdown file", async () => {
    const deps = makeDeps();
    await seed(deps);
    await addProcessedNote(deps, "Old call", "2026-10-01T10:00:00.000Z");
    await addProcessedNote(deps, "Last week", "2026-11-27T10:00:00.000Z");
    await uploadAndProcess(deps);
    await run(deps, component("prop:ok:1", { message: { id: "m1", channel_id: "chan-notes", components: [] } }));

    const res = await run(deps, command("notes", [sub("rolling", [int("weeks", 2)])]));
    expect(res).toEqual({ type: 5, data: { flags: 64 } });
    const reply = deps.fakeDiscord.originalEdits().at(-1);
    expect(reply.content).toBe("Call notes from the last 2 weeks: 2 calls.");
    expect(reply.attachments).toEqual([{ id: 0, filename: "call-notes-last-2-weeks-2026-12-04.md" }]);
    const md = reply.fileContents[0] as string;
    expect(md).toMatch(/^# Call notes: the last 2 weeks\n\n2026-11-20 to 2026-12-04 · 2 calls\n/);
    expect(md).not.toContain("Old call");
    expect(md.indexOf("## Last week")).toBeLessThan(md.indexOf("## Acme kickoff"));
    expect(md).toContain("2026-12-04 · call.vtt · uploaded by Alex");
    expect(md).toContain("### Business points\n\n**Website**\n\n- Acme wants a launch in January.");
    expect(md).toContain("### Open questions\n\n- Who writes the copy?");
    expect(md).toContain("- [confirmed as task #2] P1 · Task: “Draft the sitemap” · high priority · @Sam · due Fri 11 Dec");
    expect(md).toContain("- [pending] P2 · Task: “Send the quote”");
    expect(md).not.toContain("<@");
  });

  it("caps the window at 12 weeks and handles an empty period", async () => {
    const deps = makeDeps();
    await seed(deps);
    const file = await rollingNotesMarkdown(deps, 1);
    expect(file).toMatchObject({ count: 0, filename: "call-notes-last-1-week-2026-12-04.md" });
    expect(file.markdown).toContain("No call notes in this period.");
    await run(deps, command("notes", [sub("rolling", [int("weeks", 50)])]));
    expect(deps.fakeDiscord.originalEdits().at(-1).content).toBe("Call notes from the last 12 weeks: 0 calls.");
  });
});

describe("weekly report", () => {
  it("includes the week's call notes as a digest", async () => {
    const deps = makeDeps();
    await seed(deps);
    await uploadAndProcess(deps);
    const data = await gatherWeekly(deps, "2026-12-07");
    expect(data.notes).toEqual([{ id: 1, date: "2026-12-04", title: "Acme kickoff", summary: "We met Acme about their new website." }]);
    expect(weeklyUserPrompt(data)).toContain("Calls this week (1):\n<call_notes>\n2026-12-04 | Acme kickoff\nWe met Acme about their new website.\n</call_notes>");
    expect(plainSections(data).notes).toBe("• Fri 4 Dec: Acme kickoff");
    expect((await gatherWeekly(deps, "2026-12-14")).notes).toEqual([]);
  });
});
