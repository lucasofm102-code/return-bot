import { afterEach, describe, expect, it } from "vitest";
import { applyCheckinAnalysis } from "../src/checkin/apply";
import { REFUSAL_MESSAGE, UNAVAILABLE_MESSAGE, UNREADABLE_MESSAGE } from "../src/checkin/reply";
import { getCheckin } from "../src/checkin/store";
import { DATA_NOT_INSTRUCTIONS } from "../src/claude/client";
import type { CheckinAnalysis, TaskChange } from "../src/claude/schemas";
import { listBatchEvents } from "../src/db/changelog";
import { channelKey, setSetting } from "../src/db/settings";
import { getProposal, proposalAppliers } from "../src/proposals";
import { handleInteraction } from "../src/router";
import { addTask, getTask, listTasks } from "../src/tasks/model";
import {
  ALEX,
  backgroundCollector,
  claudeJson,
  claudeRefusal,
  command,
  component,
  int,
  makeDeps,
  modalSubmit,
  OUTSIDER,
  runStartedJobs,
  SAM,
  seedMembers,
  str,
  sub,
  testConfig,
  type TestDeps,
} from "./helpers";

const change = (c: Partial<TaskChange> & Pick<TaskChange, "action">): TaskChange => ({
  task_id: null,
  title: null,
  assignee_id: null,
  priority: null,
  due_date: null,
  blocked_by: null,
  quote: "",
  ...c,
});

const reading = (r: Partial<CheckinAnalysis> = {}): CheckinAnalysis => ({
  task_changes: [],
  in_progress: [],
  next: [],
  blockers: [],
  decisions: [],
  expenses: [],
  ...r,
});

async function run(deps: TestDeps, interaction: ReturnType<typeof command>) {
  const bg = backgroundCollector();
  const res = (await handleInteraction(interaction, deps, bg.waitUntil)) as any;
  await bg.flush();
  return res;
}

const meta = { actor: ALEX, source: "command" as const, batchId: "seed", at: "2026-12-01T09:00:00.000Z" };

/** Members, channels and three tasks: #1 Logo (Sam), #2 Pitch deck, #3 Invoice. */
async function seed(deps: TestDeps) {
  await seedMembers(deps);
  await setSetting(deps.db, channelKey("changelog"), "chan-log");
  await setSetting(deps.db, channelKey("tasks"), "chan-tasks");
  await addTask(deps.db, { title: "Logo", assigneeId: SAM }, meta);
  await addTask(deps.db, { title: "Pitch deck" }, meta);
  await addTask(deps.db, { title: "Invoice" }, meta);
}

async function checkIn(deps: TestDeps, text: string, reply: Parameters<TestDeps["fakeClaude"]["queue"]>[0]) {
  deps.fakeClaude.queue(reply);
  const res = await run(deps, command("checkin", [str("text", text)]));
  await runStartedJobs(deps);
  return res;
}

const lastReply = (deps: TestDeps) => deps.fakeDiscord.originalEdits().at(-1);

describe("check-in", () => {
  it("applies valid task changes through the change log and replies with Undo buttons", async () => {
    const deps = makeDeps();
    await seed(deps);
    const res = await checkIn(
      deps,
      "Logo is done. Starting the pitch deck, Sam will take it over. Invoice can wait, low priority, due the 18th, waiting on the client. New: brand guide for Acme, Sam, high, by next Friday.",
      claudeJson(
        reading({
          task_changes: [
            change({ action: "create", title: "Brand guide for Acme", assignee_id: SAM, priority: "high", due_date: "2026-12-11" }),
            change({ action: "done", task_id: 1 }),
            change({ action: "start", task_id: 2 }),
            change({ action: "assign", task_id: 2, assignee_id: SAM }),
            change({ action: "priority", task_id: 3, priority: "low" }),
            change({ action: "due", task_id: 3, due_date: "2026-12-18" }),
            change({ action: "block", task_id: 3, blocked_by: "waiting on the client" }),
          ],
          in_progress: ["pitch deck"],
          next: ["brand guide"],
          blockers: ["client feedback on the invoice"],
        }),
      ),
    );

    // Deferred within 3 seconds, text saved, Workflow started.
    expect(res.type).toBe(5);
    expect(deps.fakeJobs.started[0]).toMatchObject({ id: "checkin-1", params: { type: "checkin", checkinId: 1 } });

    // Claude was asked with effort low, the update as data, and the safety sentence.
    const request = deps.fakeClaude.requests[0]!;
    expect(request.effort).toBe("low");
    expect(request.system).toContain(DATA_NOT_INSTRUCTIONS);
    expect(request.user).toContain("<checkin>\nLogo is done.");
    expect(request.user).toContain("#1 | status open | priority medium | assignee " + SAM);
    expect(request.user).toContain(`${ALEX} | Alex`);
    expect(request.user).toContain("Today is Friday 2026-12-04");

    expect(await getTask(deps.db, 1)).toMatchObject({ status: "done" });
    expect(await getTask(deps.db, 2)).toMatchObject({ status: "in_progress", assigneeId: SAM });
    expect(await getTask(deps.db, 3)).toMatchObject({ status: "blocked", priority: "low", dueDate: "2026-12-18", blockedBy: "waiting on the client" });
    expect(await getTask(deps.db, 4)).toMatchObject({ title: "Brand guide for Acme", assigneeId: SAM, priority: "high", dueDate: "2026-12-11" });

    const events = await listBatchEvents(deps.db, "checkin-1");
    expect(events).toHaveLength(4); // one per task: the three changes to #3 are merged
    expect(events.every((e) => e.source === "checkin" && e.actor === ALEX)).toBe(true);

    const reply = lastReply(deps);
    const description = reply.embeds[0].description as string;
    expect(reply.embeds[0].title).toBe("Check-in");
    expect(description).toContain("**In progress:** pitch deck");
    expect(description).toContain("**Blockers:** client feedback on the invoice");
    expect(description).toContain(`• E${events[0]!.id} · created task #4 “Brand guide for Acme”`);
    expect(description).toContain("task #1 “Logo”: status: open → done");
    expect(description).not.toContain("Skipped");
    const buttons = reply.components.flatMap((r: any) => r.components.map((c: any) => c.custom_id));
    expect(buttons).toEqual(events.map((e) => `undo:${e.id}`));

    // Sam hears about the changes to their tasks in one DM; the author gets none.
    const dms = deps.fakeDiscord.dms(SAM);
    expect(dms).toHaveLength(1);
    expect(dms[0].content).toContain(`<@${ALEX}>'s check-in changed your tasks`);
    expect(dms[0].content).toContain("task #1");
    expect(dms[0].content).toContain("task #2");
    expect(dms[0].content).toContain("task #4");
    expect(deps.fakeDiscord.dms(ALEX)).toHaveLength(0);

    expect(deps.fakeDiscord.messagesTo("chan-log")[0].content).toContain(`**Check-in** by <@${ALEX}>`);
    expect(deps.fakeDiscord.messagesTo("chan-tasks")).toHaveLength(1);
    expect((await getCheckin(deps.db, 1))!.status).toBe("applied");
  });

  it("skips and reports invalid task IDs, non-team assignees and impossible dates", async () => {
    const deps = makeDeps();
    await seed(deps);
    await checkIn(
      deps,
      "whatever",
      claudeJson(
        reading({
          task_changes: [
            change({ action: "done", task_id: 99 }),
            change({ action: "assign", task_id: 1, assignee_id: OUTSIDER }),
            change({ action: "create", title: "Hire a designer", assignee_id: OUTSIDER }),
            change({ action: "create", title: "Leap day party", due_date: "2026-02-30" }),
            change({ action: "due", task_id: 1, due_date: "next week" }),
            change({ action: "block", task_id: 1, blocked_by: "#1" }),
            change({ action: "block", task_id: 1, blocked_by: "#42" }),
            change({ action: "start", task_id: null }),
            change({ action: "create", title: "  " }),
            change({ action: "done", task_id: 2 }),
          ],
          decisions: [{ text: "Drop the old logo", task_id: 99 }],
          expenses: [
            { amount: 20, currency: null, category: "Software", paid_by: OUTSIDER, note: "Fonts", spent_on: null },
            { amount: -5, currency: null, category: "Software", paid_by: null, note: "Refund?", spent_on: null },
            { amount: 5, currency: "euros", category: "Software", paid_by: null, note: "Icons", spent_on: null },
            { amount: 5, currency: null, category: "Software", paid_by: null, note: "Stock photo", spent_on: "2026-13-01" },
          ],
        }),
      ),
    );

    const tasks = await listTasks(deps.db, { status: "all" });
    expect(tasks).toHaveLength(3); // nothing created
    expect(tasks.map((t) => [t.id, t.status, t.assigneeId, t.dueDate])).toEqual([
      [1, "open", SAM, null],
      [2, "done", null, null],
      [3, "open", null, null],
    ]);
    expect(await listBatchEvents(deps.db, "checkin-1")).toHaveLength(1);
    expect(await getProposal(deps.db, 1)).toBeNull();

    const description = lastReply(deps).embeds[0].description as string;
    for (const line of [
      "• done #99: there's no task #99",
      `• assign #1 to <@${OUTSIDER}>: <@${OUTSIDER}> isn't a team member`,
      `• create “Hire a designer”: <@${OUTSIDER}> isn't a team member`,
      '• create “Leap day party”: "2026-02-30" isn\'t a real date',
      '• set #1 due next week: "next week" isn\'t a real date',
      "• block #1: a task can't block itself",
      "• block #1: there's no task #42",
      "• start #?: no task number",
      "• create “”: no title",
      "• decision “Drop the old logo”: there's no task #99",
      `• expense “Fonts”: <@${OUTSIDER}> isn't a team member`,
      "• expense “Refund?”: the amount isn't a positive number",
      '• expense “Icons”: "euros" isn\'t a currency code',
      '• expense “Stock photo”: "2026-13-01" isn\'t a real date',
    ]) {
      expect(description).toContain(line);
    }
    expect(deps.fakeDiscord.dms(SAM)).toHaveLength(0);
  });

  it("changes nothing on a refusal and points to the slash commands", async () => {
    const deps = makeDeps();
    await seed(deps);
    await checkIn(deps, "something Claude won't touch", claudeRefusal("cyber"));
    expect(lastReply(deps).content).toBe(REFUSAL_MESSAGE);
    expect(REFUSAL_MESSAGE).toContain("/task add");
    expect(await listBatchEvents(deps.db, "checkin-1")).toHaveLength(0);
    expect(deps.fakeDiscord.messagesTo("chan-log")).toHaveLength(0);
    const row = await getCheckin(deps.db, 1);
    expect(row).toMatchObject({ status: "refused", text: "something Claude won't touch" });
    expect(row!.result!.failure).toEqual({ reason: "refusal", detail: "cyber" });
  });

  it("changes nothing when the reply doesn't match the schema", async () => {
    const deps = makeDeps();
    await seed(deps);
    await checkIn(deps, "hello", claudeJson({ task_changes: [{ action: "explode", task_id: 1 }] }));
    expect(lastReply(deps).content).toBe(UNREADABLE_MESSAGE);
    expect((await getCheckin(deps.db, 1))!.status).toBe("failed");
    expect(await listBatchEvents(deps.db, "checkin-1")).toHaveLength(0);
  });

  it("tells the person when Claude can't be reached after retries", async () => {
    const deps = makeDeps();
    await seed(deps);
    deps.fakeClaude.queue(() => {
      throw new Error("overloaded");
    });
    await run(deps, command("checkin", [str("text", "update")]));
    await expect(runStartedJobs(deps)).rejects.toThrow("overloaded");
    expect(lastReply(deps).content).toBe(UNAVAILABLE_MESSAGE);
    expect((await getCheckin(deps.db, 1))!.status).toBe("failed");
  });

  it("never applies a check-in twice", async () => {
    const deps = makeDeps();
    await seed(deps);
    const analysis = reading({ task_changes: [change({ action: "create", title: "Once" }), change({ action: "done", task_id: 1 })] });
    const ctx = { db: deps.db, authorId: ALEX, today: "2026-12-04", members: [{ userId: ALEX, name: "Alex" }], config: testConfig() };
    const m = { actor: ALEX, source: "checkin" as const, batchId: "checkin-7", at: "2026-12-04T10:00:00.000Z", checkinId: 7 };
    const first = await applyCheckinAnalysis(analysis, ctx, m);
    const again = await applyCheckinAnalysis(analysis, ctx, m); // a retried Workflow step
    expect(again.eventIds).toEqual(first.eventIds);
    expect(await listTasks(deps.db, { status: "all" })).toHaveLength(4);

    // Re-running the whole job after it finished doesn't ask Claude again.
    await checkIn(deps, "x", claudeJson(reading()));
    deps.fakeJobs.queued.push({ ...deps.fakeJobs.started.at(-1)! });
    await runStartedJobs(deps);
    expect(deps.fakeClaude.requests).toHaveLength(1);
  });
});

describe("proposals from a check-in", () => {
  afterEach(() => {
    delete proposalAppliers.expense;
  });

  it("saves decisions and expenses as proposals with Confirm and Dismiss buttons", async () => {
    const deps = makeDeps();
    await seed(deps);
    await checkIn(
      deps,
      "We decided to go with the blue logo. I paid 12.50 for fonts.",
      claudeJson(
        reading({
          decisions: [{ text: "Go with the blue logo", task_id: 1 }],
          expenses: [{ amount: 12.5, currency: null, category: "Content", paid_by: null, note: "Fonts", spent_on: null }],
        }),
      ),
    );
    expect(await getProposal(deps.db, 1)).toMatchObject({ kind: "decision", status: "pending", payload: { text: "Go with the blue logo", taskId: 1 } });
    expect(await getProposal(deps.db, 2)).toMatchObject({
      kind: "expense",
      payload: { amountCents: 1250, currency: "EUR", category: "Content", paidBy: ALEX, note: "Fonts", spentOn: "2026-12-04" },
    });

    const reply = lastReply(deps);
    const description = reply.embeds[0].description as string;
    expect(description).toContain("No task changes.");
    expect(description).toContain("• P1 · Decision: “Go with the blue logo” (task #1)");
    expect(description).toContain(`• P2 · Expense: 12.50 EUR · Content · paid by <@${ALEX}> · Fri 4 Dec · “Fonts”`);
    const rows = reply.components.map((r: any) => r.components.map((c: any) => c.custom_id));
    expect(rows).toEqual([
      ["prop:ok:1", "prop:no:1"],
      ["prop:ok:2", "prop:no:2"],
    ]);

    // Dismiss P1: the message keeps P2's buttons and shows P1 as dismissed.
    const message = { id: "m1", channel_id: "channel-here", components: reply.components };
    const dismissed = await run(deps, component("prop:no:1", { message, user: SAM }));
    expect(dismissed.type).toBe(7);
    expect(dismissed.data.components[0].components).toEqual([expect.objectContaining({ label: "Dismissed P1", disabled: true })]);
    expect(dismissed.data.components[1].components.map((c: any) => c.custom_id)).toEqual(["prop:ok:2", "prop:no:2"]);
    expect(await getProposal(deps.db, 1)).toMatchObject({ status: "dismissed", resolvedBy: SAM });
    expect((await run(deps, component("prop:ok:1", { message }))).data.content).toContain(`P1 was already dismissed by <@${SAM}>`);

    // Without an applier for expenses, Confirm saves nothing.
    expect((await run(deps, component("prop:ok:2", { message }))).data.content).toContain("isn't available yet");
    expect((await getProposal(deps.db, 2))!.status).toBe("pending");

    // With one, it confirms once.
    proposalAppliers.expense = async () => ({ ok: true, entityId: 7, batchId: "none", label: "expense #7" });
    const confirmed = await run(deps, component("prop:ok:2", { message }));
    expect(confirmed.type).toBe(7);
    expect(confirmed.data.components[1].components).toEqual([expect.objectContaining({ label: "✓ P2: expense #7", disabled: true })]);
    expect(await getProposal(deps.db, 2)).toMatchObject({ status: "confirmed", entityId: 7, resolvedBy: ALEX });
    expect((await run(deps, component("prop:ok:2", { message }))).data.content).toContain("already confirmed");
  });

  it("puts a failed confirmation back to pending", async () => {
    const deps = makeDeps();
    await seed(deps);
    await checkIn(deps, "paid 5", claudeJson(reading({ expenses: [{ amount: 5, currency: null, category: "Other", paid_by: null, note: "x", spent_on: null }] })));
    proposalAppliers.expense = async () => ({ ok: false, message: "the category was removed" });
    const res = await run(deps, component("prop:ok:1"));
    expect(res.data.content).toBe("I couldn't save P1: the category was removed");
    expect((await getProposal(deps.db, 1))!.status).toBe("pending");
  });

  it("moves Confirm buttons to extra messages when they don't fit", async () => {
    const deps = makeDeps();
    await seed(deps);
    for (let i = 0; i < 12; i++) await addTask(deps.db, { title: `Extra ${i}` }, meta);
    await checkIn(
      deps,
      "all done",
      claudeJson(
        reading({
          task_changes: Array.from({ length: 15 }, (_, i) => change({ action: "done", task_id: i + 1 })),
          decisions: Array.from({ length: 6 }, (_, i) => ({ text: `Decision ${i + 1}`, task_id: null })),
        }),
      ),
    );
    const main = lastReply(deps);
    expect(main.components).toHaveLength(3); // 15 Undo buttons
    const followups = deps.fakeDiscord.find("POST", /^\/webhooks\//).map((r) => r.body);
    expect(followups).toHaveLength(2);
    expect(followups[0].components).toHaveLength(5);
    expect(followups[1].components).toHaveLength(1);
    expect(followups[1].content).toContain("P6 · Decision: “Decision 6”");
  });
});

describe("check-in entry points", () => {
  it("opens the form from /checkin and from the Check in button, and processes the form", async () => {
    const deps = makeDeps();
    await seed(deps);
    const viaCommand = await run(deps, command("checkin"));
    expect(viaCommand.type).toBe(9);
    expect(viaCommand.data.custom_id).toBe("checkin");
    expect(viaCommand.data.components[0].component.max_length).toBe(4000);
    const viaButton = await run(deps, component("checkin-open"));
    expect(viaButton.type).toBe(9);

    deps.fakeClaude.queue(claudeJson(reading({ task_changes: [change({ action: "start", task_id: 3 })] })));
    const submitted = await run(deps, modalSubmit("checkin", { update: "Starting the invoice" }));
    expect(submitted.type).toBe(5);
    expect(submitted.data.flags).toBeUndefined(); // the reply is public, for the team
    expect((await getCheckin(deps.db, 1))!.text).toBe("Starting the invoice");
    await runStartedJobs(deps);
    expect(await getTask(deps.db, 3)).toMatchObject({ status: "in_progress", assigneeId: ALEX });
  });

  it("rejects an empty update", async () => {
    const deps = makeDeps();
    const res = await run(deps, command("checkin", [str("text", "   ")]));
    expect(res.data.content).toBe("The update is empty.");
    expect(deps.fakeJobs.started).toHaveLength(0);
  });

  it("/task update focuses Claude on one task and replies privately", async () => {
    const deps = makeDeps();
    await seed(deps);
    expect((await run(deps, command("task", [sub("update", [int("id", 9), str("text", "x")])]))).data.content).toBe("There's no task #9.");

    deps.fakeClaude.queue(claudeJson(reading({ task_changes: [change({ action: "due", task_id: 1, due_date: "2026-12-09" })] })));
    const res = await run(deps, command("task", [sub("update", [int("id", 1), str("text", "Client wants it Wednesday")])]));
    expect(res.type).toBe(5);
    expect(res.data.flags).toBe(64);
    await runStartedJobs(deps);

    const request = deps.fakeClaude.requests[0]!;
    expect(request.effort).toBe("low");
    expect(request.purpose).toBe("task_update");
    expect(request.user).toContain("This update is about task #1.");
    expect(await getCheckin(deps.db, 1)).toMatchObject({ kind: "task_update", taskId: 1 });
    expect(await getTask(deps.db, 1)).toMatchObject({ dueDate: "2026-12-09" });
    expect(lastReply(deps).embeds[0].title).toBe("Update on task #1");
    expect(deps.fakeDiscord.dms(SAM)[0].content).toContain("task update changed your tasks");
  });
});
