import { describe, expect, it } from "vitest";
import { insertCheckin } from "../src/checkin/store";
import { channelKey, setSetting } from "../src/db/settings";
import { runScheduled } from "../src/scheduler/dispatcher";
import { addTask, changeTask } from "../src/tasks/model";
import { ALEX, claudeJson, claudeRefusal, makeDeps, runStartedJobs, SAM, seedMembers, type TestDeps } from "./helpers";

const at = (iso: string) => ({ actor: ALEX, source: "command" as const, batchId: `b-${iso}`, at: iso });

/**
 * Lisbon is on UTC+0 in December. Today is Friday 4 Dec 2026.
 * #1 in progress (Sam), #2 high and overdue, #3 finished yesterday, #4 added yesterday,
 * #5 added this morning (not "yesterday").
 */
async function seed(deps: TestDeps) {
  await seedMembers(deps);
  await setSetting(deps.db, channelKey("check-in"), "chan-checkin");
  const { task: t1 } = await addTask(deps.db, { title: "Logo", assigneeId: SAM }, at("2026-11-20T09:00:00.000Z"));
  await changeTask(deps.db, t1, { status: "in_progress" }, at("2026-11-21T09:00:00.000Z"));
  await addTask(deps.db, { title: "Tax filing", priority: "high", dueDate: "2026-12-01" }, at("2026-11-20T09:00:00.000Z"));
  const { task: t3 } = await addTask(deps.db, { title: "Invoice Acme" }, at("2026-11-25T09:00:00.000Z"));
  await changeTask(deps.db, t3, { status: "done" }, at("2026-12-03T23:30:00.000Z"));
  await addTask(deps.db, { title: "Brand guide" }, at("2026-12-03T00:15:00.000Z"));
  await addTask(deps.db, { title: "Fresh today" }, at("2026-12-04T00:30:00.000Z"));
  await insertCheckin(deps.db, { authorId: SAM, kind: "checkin", taskId: null, text: "Sent the Acme invoice.", at: "2026-12-03T17:00:00.000Z" });
  await insertCheckin(deps.db, { authorId: ALEX, kind: "checkin", taskId: null, text: "Two days ago", at: "2026-12-02T17:00:00.000Z" });
}

describe("morning post", () => {
  it("starts once a day at CHECKIN_TIME in TIMEZONE", async () => {
    const deps = makeDeps({ now: "2026-12-04T10:00:00.000Z" });
    await seed(deps);
    expect(await runScheduled(deps, new Date("2026-12-04T09:45:00.000Z"))).not.toContain("checkin");
    expect(await runScheduled(deps, new Date("2026-12-04T10:00:00.000Z"))).toContain("checkin");
    expect(await runScheduled(deps, new Date("2026-12-04T10:15:00.000Z"))).not.toContain("checkin");
    expect(deps.fakeJobs.started).toEqual([{ id: "morning-2026-12-04", params: { type: "morning_post", date: "2026-12-04" } }]);
  });

  it("posts yesterday, in progress, checked top priorities and overdue, with a Check in button", async () => {
    const deps = makeDeps({ now: "2026-12-04T10:00:00.000Z" });
    await seed(deps);
    deps.fakeClaude.queue(
      claudeJson({
        yesterday: "Sam sent the Acme invoice and a brand guide task was added.",
        top_priorities: [
          { task_id: 2, why: "It's overdue." },
          { task_id: 99, why: "Made up" },
          { task_id: 3, why: "Already done" },
          { task_id: 2, why: "Twice" },
          { task_id: 1, why: "Keeps the client happy" },
        ],
      }),
    );
    await runScheduled(deps, new Date("2026-12-04T10:00:00.000Z"));
    await runStartedJobs(deps);

    const request = deps.fakeClaude.requests[0]!;
    expect(request.effort).toBe("medium");
    expect(request.user).toContain("Yesterday was 2026-12-03");
    expect(request.user).toMatch(/<changes>[\s\S]*task #3 “Invoice Acme”: status: open → done/);
    expect(request.user).toContain("created task #4");
    expect(request.user).not.toContain("Fresh today”"); // created today, not yesterday
    expect(request.user).toContain("From Sam:\nSent the Acme invoice.");
    expect(request.user).not.toContain("Two days ago");

    const [post] = deps.fakeDiscord.messagesTo("chan-checkin");
    const embed = post.embeds[0];
    expect(embed.title).toBe("Good morning · Fri 4 Dec");
    const d = embed.description as string;
    expect(d).toContain("Sam sent the Acme invoice");
    expect(d).toContain(`**In progress** (1)\n▶️ #1 Logo · <@${SAM}>`);
    expect(d).toContain("**Top priorities**\n#2 Tax filing · unassigned · **overdue** Tue 1 Dec — It's overdue.");
    expect(d).toContain("▶️ #1 Logo · <@500000000000000005> · no due date — Keeps the client happy");
    expect(d).not.toContain("Made up");
    expect(d).not.toContain("Already done");
    expect(d).toContain("**Overdue** (1)");
    expect(post.components[0].components[0]).toMatchObject({ custom_id: "checkin-open", label: "Check in" });
  });

  it("still posts, with a plain summary, when Claude refuses", async () => {
    const deps = makeDeps({ now: "2026-12-04T10:00:00.000Z" });
    await seed(deps);
    deps.fakeClaude.queue(claudeRefusal());
    await runScheduled(deps, new Date("2026-12-04T10:00:00.000Z"));
    await runStartedJobs(deps);
    const d = deps.fakeDiscord.messagesTo("chan-checkin")[0].embeds[0].description as string;
    expect(d).toContain("**Yesterday**\n1 task done, 1 added, 1 check-in.");
    // Fallback priorities: the top of the open list (high first), skipping blocked tasks.
    expect(d).toMatch(/\*\*Top priorities\*\*\n#2 Tax filing/);
  });

  it("still posts when Claude can't be reached", async () => {
    const deps = makeDeps({ now: "2026-12-04T10:00:00.000Z" });
    await seed(deps);
    deps.fakeClaude.queue(() => {
      throw new Error("network down");
    });
    await runScheduled(deps, new Date("2026-12-04T10:00:00.000Z"));
    await runStartedJobs(deps);
    expect(deps.fakeDiscord.messagesTo("chan-checkin")).toHaveLength(1);
  });

  it("skips the post (but still sends reminders) before /setup", async () => {
    const deps = makeDeps({ now: "2026-12-04T10:00:00.000Z" });
    await seedMembers(deps);
    await addTask(deps.db, { title: "Due tomorrow", assigneeId: SAM, dueDate: "2026-12-05" }, at("2026-12-01T09:00:00.000Z"));
    await runScheduled(deps, new Date("2026-12-04T10:00:00.000Z"));
    await runStartedJobs(deps);
    expect(deps.fakeClaude.requests).toHaveLength(0);
    expect(deps.fakeDiscord.dms(SAM)).toHaveLength(1);
  });
});
