import { describe, expect, it } from "vitest";
import { decodeChartUrl } from "../src/charts";
import { createEntity, listBatchEvents } from "../src/db/changelog";
import { channelKey, setSetting } from "../src/db/settings";
import { handleInteraction } from "../src/router";
import { runScheduled } from "../src/scheduler/dispatcher";
import { addTask, changeTask, getTask } from "../src/tasks/model";
import { embedCharacters } from "../src/weekly/report";
import { closeDuePolls, getPoll, recordVote, tallyVotes, voterPicks } from "../src/weekly/vote";
import {
  ALEX,
  backgroundCollector,
  claudeJson,
  claudeRefusal,
  component,
  makeDeps,
  runStartedJobs,
  SAM,
  seedMembers,
  type TestDeps,
} from "./helpers";

const at = (iso: string) => ({ actor: ALEX, source: "command" as const, batchId: `b-${iso}-${Math.random()}`, at: iso });

// Monday 7 Dec 2026, 10:00 in Lisbon (UTC+0 in winter). The week is Mon 30 Nov – Sun 6 Dec.
const MONDAY = "2026-12-07T10:00:00.000Z";

async function run(deps: TestDeps, interaction: ReturnType<typeof component>) {
  const bg = backgroundCollector();
  const res = (await handleInteraction(interaction, deps, bg.waitUntil)) as any;
  await bg.flush();
  return res;
}

async function seed(deps: TestDeps) {
  await seedMembers(deps);
  await setSetting(deps.db, channelKey("weekly"), "chan-weekly");
  await setSetting(deps.db, channelKey("changelog"), "chan-log");
  await setSetting(deps.db, channelKey("tasks"), "chan-tasks");
  // #1 old and open, #2 finished this week, #3 added this week and overdue, #4 blocked
  await addTask(deps.db, { title: "Old open task", priority: "high" }, at("2026-11-01T09:00:00.000Z"));
  const { task: t2 } = await addTask(deps.db, { title: "Website launch", assigneeId: SAM }, at("2026-11-10T09:00:00.000Z"));
  await changeTask(deps.db, t2, { status: "done" }, at("2026-12-02T15:00:00.000Z"));
  await addTask(deps.db, { title: "Send proposal", dueDate: "2026-12-04" }, at("2026-12-01T09:00:00.000Z"));
  const { task: t4 } = await addTask(deps.db, { title: "Print flyers", priority: "low" }, at("2026-11-15T09:00:00.000Z"));
  await changeTask(deps.db, t4, { status: "blocked", blockedBy: "waiting for the printer" }, at("2026-12-03T09:00:00.000Z"));
  await createEntity(deps.db, "decision", { text: "Raise our day rate", status: "active", created_by: ALEX, created_at: "2026-12-02T10:00:00.000Z" }, at("2026-12-02T10:00:00.000Z"));
  await createEntity(
    deps.db,
    "expense",
    { amount_cents: 4900, currency: "EUR", category: "Software", paid_by: SAM, note: "Figma", spent_on: "2026-12-03", created_by: SAM, created_at: "2026-12-03T10:00:00.000Z" },
    at("2026-12-03T10:00:00.000Z"),
  );
}

const report = {
  summary: "A steady week: the website launched.",
  done: "• #2 Website launch (Sam)",
  added: "• #3 Send proposal",
  overdue: "• #3 Send proposal was due Friday",
  blockers: "• #4 waits for the printer",
  decisions: "• Raise our day rate",
  spending: "• Software: 49.00 EUR",
  notes: "No calls this week.",
};

describe("vote counting", () => {
  const votes = (...v: Array<[("high" | "low"), number]>) => v.map(([choice, taskId]) => ({ choice, taskId }));
  const outcomes = (voters: number, v: ReturnType<typeof votes>, ids = [1]) => tallyVotes(ids, voters, v).map((t) => t.outcome);

  it("changes nothing when nobody voted", () => {
    expect(outcomes(0, [], [1, 2])).toEqual(["keep", "keep"]);
  });

  it("needs at least half of the voters", () => {
    expect(outcomes(1, votes(["high", 1]))).toEqual(["high"]);
    expect(outcomes(2, votes(["high", 1]))).toEqual(["high"]); // exactly half
    expect(outcomes(3, votes(["high", 1]))).toEqual(["medium"]); // a third isn't enough
    expect(outcomes(3, votes(["low", 1], ["low", 1]))).toEqual(["low"]);
    expect(outcomes(4, votes(["low", 1], ["low", 1]))).toEqual(["low"]);
  });

  it("keeps the current priority when high and low both reach half", () => {
    expect(outcomes(2, votes(["high", 1], ["low", 1]))).toEqual(["keep"]);
    expect(outcomes(4, votes(["high", 1], ["high", 1], ["low", 1], ["low", 1]))).toEqual(["keep"]);
  });

  it("makes a task Medium when neither side reaches half, including tasks nobody picked", () => {
    expect(outcomes(4, votes(["high", 1], ["low", 1]))).toEqual(["medium"]);
    expect(outcomes(2, [], [1])).toEqual(["medium"]); // voters who cleared their picks still count
  });

  it("counts each task separately", () => {
    expect(tallyVotes([1, 2, 3], 2, votes(["high", 1], ["high", 1], ["low", 2])).map((t) => [t.taskId, t.high, t.low, t.outcome])).toEqual([
      [1, 2, 0, "high"],
      [2, 0, 1, "low"],
      [3, 0, 0, "medium"],
    ]);
  });
});

describe("weekly report", () => {
  it("posts the report with four charts and opens the vote, once per week", async () => {
    const deps = makeDeps({ now: MONDAY });
    await seed(deps);
    deps.fakeClaude.queue(claudeJson(report));
    expect(await runScheduled(deps, new Date("2026-12-07T09:45:00.000Z"))).not.toContain("weekly");
    expect(await runScheduled(deps, new Date(MONDAY))).toContain("weekly");
    expect(await runScheduled(deps, new Date("2026-12-07T10:30:00.000Z"))).not.toContain("weekly");
    expect(deps.fakeJobs.started.filter((j) => j.params.type === "weekly_report")).toEqual([
      { id: "weekly-2026-W50", params: { type: "weekly_report", date: "2026-12-07", reportKey: "2026-W50" } },
    ]);
    await runStartedJobs(deps);

    const request = deps.fakeClaude.requests[0]!;
    expect(request.effort).toBe("medium");
    expect(request.user).toContain("from Monday 2026-11-30 to Sunday 2026-12-06");
    expect(request.user).toMatch(/Finished this week \(1\):\n<done_tasks>\n#2 \| medium \| Sam \| due none \| Website launch/);
    expect(request.user).toMatch(/Added this week \(1\):\n<added_tasks>\n#3/);
    expect(request.user).toContain("Raise our day rate");
    expect(request.user).toContain("Software | 49.00 EUR");

    const [reportMsg, voteMsg] = deps.fakeDiscord.messagesTo("chan-weekly");
    expect(reportMsg.embeds).toHaveLength(5);
    const [main, ...charts] = reportMsg.embeds;
    expect(main.title).toBe("Weekly report · Mon 30 Nov – Sun 6 Dec");
    expect(main.description).toBe(report.summary);
    expect(main.fields.map((f: any) => f.name)).toEqual([
      "✅ Done (1)",
      "🆕 Added (1)",
      "⏰ Overdue (1)",
      "⛔ Blockers (1)",
      "🧭 Decisions (1)",
      "💸 Spending (49.00 EUR)",
      "📝 Call notes (0)",
    ]);
    expect(embedCharacters(reportMsg.embeds)).toBeLessThanOrEqual(6000);
    expect(charts.map((c: any) => c.title)).toEqual(["Open tasks by person", "Open tasks by priority", "Opened vs closed (8 weeks)", "Spending by category (this month)"]);
    for (const c of charts) {
      expect(decodeChartUrl(c.image.url)).toBeTruthy();
      expect(decodeURIComponent(c.image.url)).not.toContain("Website launch");
    }

    // The vote: two menus over the open tasks, oldest first.
    const menus = voteMsg.components.slice(0, 2).map((r: any) => r.components[0]);
    expect(menus.map((m: any) => [m.custom_id, m.placeholder, m.min_values, m.max_values])).toEqual([
      ["vote:1:high", "High priority", 0, 3],
      ["vote:1:low", "Low priority", 0, 3],
    ]);
    expect(menus[0].options.map((o: any) => o.value)).toEqual(["1", "4", "3"]);
    expect(menus[0].options[0]).toEqual({ label: "#1 Old open task", value: "1", description: "now high · unassigned" });
    const poll = await getPoll(deps.db, 1);
    expect(poll).toMatchObject({ weekKey: "2026-W50", channelId: "chan-weekly", status: "open", closesAt: "2026-12-08T10:00:00.000Z" });
    expect(poll!.messageId).toBeTruthy();

    const stored = await deps.db.prepare("SELECT status, content_json FROM reports WHERE week_key = '2026-W50'").first<{ status: string; content_json: string }>();
    expect(stored!.status).toBe("posted");
    expect(JSON.parse(stored!.content_json)).toMatchObject({ source: "claude", sections: report });
  });

  it("posts a plain report when Claude refuses", async () => {
    const deps = makeDeps({ now: MONDAY });
    await seed(deps);
    deps.fakeClaude.queue(claudeRefusal());
    await runScheduled(deps, new Date(MONDAY));
    await runStartedJobs(deps);
    const main = deps.fakeDiscord.messagesTo("chan-weekly")[0].embeds[0];
    expect(main.description).toBe("1 task(s) finished, 1 added, 1 overdue, 3 open in total.");
    expect(main.fields[0].value).toContain("#2 Website launch");
    expect(main.fields[3].value).toContain("blocked by waiting for the printer");
    expect(main.fields[5].value).toBe("• Software: 49.00 EUR");
    const stored = await deps.db.prepare("SELECT content_json FROM reports").first<{ content_json: string }>();
    expect(JSON.parse(stored!.content_json)).toMatchObject({ source: "plain", claudeFailure: "refusal" });
  });

  it("caps the vote at 25 tasks", async () => {
    const deps = makeDeps({ now: MONDAY });
    await seedMembers(deps);
    await setSetting(deps.db, channelKey("weekly"), "chan-weekly");
    for (let i = 0; i < 30; i++) await addTask(deps.db, { title: `Task ${i}` }, at(`2026-11-${String(i + 1).padStart(2, "0")}T09:00:00.000Z`));
    deps.fakeClaude.queue(claudeRefusal());
    await runScheduled(deps, new Date(MONDAY));
    await runStartedJobs(deps);
    const options = deps.fakeDiscord.messagesTo("chan-weekly")[1].components[0].components[0].options;
    expect(options).toHaveLength(25);
    expect(options[0].value).toBe("1");
    expect(options[24].value).toBe("25");
  });
});

describe("voting", () => {
  async function openPoll() {
    const deps = makeDeps({ now: MONDAY });
    await seed(deps);
    deps.fakeClaude.queue(claudeJson(report));
    await runScheduled(deps, new Date(MONDAY));
    await runStartedJobs(deps);
    return deps;
  }

  it("records picks, lets people change them, and keeps each task in one menu per voter", async () => {
    const deps = await openPoll();
    const res = await run(deps, component("vote:1:high", { values: ["1", "3"] }));
    expect(res.data.flags).toBe(64);
    expect(res.data.content).toContain("Your vote: **High** #1, #3 · **Low** none");

    await run(deps, component("vote:1:low", { values: ["3", "4"] }));
    expect(await voterPicks(deps.db, 1, ALEX)).toEqual({ high: [1], low: [3, 4] });

    await run(deps, component("vote:1:high", { values: [] }));
    expect(await voterPicks(deps.db, 1, ALEX)).toEqual({ high: [], low: [3, 4] });

    const mine = await run(deps, component("vote-mine:1"));
    expect(mine.data.content).toContain("**High** none · **Low** #3, #4");

    expect((await run(deps, component("vote:1:high", { values: ["2"] }))).data.content).toBe("That task isn't part of this vote.");
  });

  it("refuses votes after the closing time", async () => {
    const deps = await openPoll();
    deps.setNow("2026-12-08T10:00:00.000Z");
    expect(await recordVote(deps, 1, ALEX, "high", ["1"])).toEqual({ ok: false, message: "This vote has closed." });
  });

  it("closes after VOTE_HOURS on a tick, applies the result with source 'vote', and posts it", async () => {
    const deps = await openPoll();
    // Alex: #1 low, #3 high. Sam: #3 high, #4 high. Two voters.
    await recordVote(deps, 1, ALEX, "low", ["1"]);
    await recordVote(deps, 1, ALEX, "high", ["3"]);
    await recordVote(deps, 1, SAM, "high", ["3", "4"]);

    deps.setNow("2026-12-08T09:45:00.000Z");
    expect(await closeDuePolls(deps)).toBe(0);

    deps.setNow("2026-12-08T10:00:00.000Z");
    await runScheduled(deps, new Date("2026-12-08T10:00:00.000Z"));
    expect(await getTask(deps.db, 1)).toMatchObject({ priority: "low" }); // 1 of 2 picked low
    expect(await getTask(deps.db, 3)).toMatchObject({ priority: "high" }); // 2 of 2 picked high
    expect(await getTask(deps.db, 4)).toMatchObject({ priority: "high" }); // 1 of 2 picked high
    expect(await getTask(deps.db, 2)).toMatchObject({ priority: "medium", status: "done" }); // not in the vote

    const events = await listBatchEvents(deps.db, "vote-1");
    expect(events).toHaveLength(3);
    expect(events.every((e) => e.source === "vote" && e.actor === "system")).toBe(true);

    const messages = deps.fakeDiscord.messagesTo("chan-weekly");
    const results = messages.at(-1).content as string;
    expect(results).toContain("**Priority vote results** · 2 voters");
    expect(results).toContain("• #1 Old open task: High → Low (0 high, 1 low)");
    expect(results).toContain("• #3 Send proposal: Medium → High (2 high, 0 low)");
    const closedEdit = deps.fakeDiscord.find("PATCH", /^\/channels\/chan-weekly\/messages\//).at(-1)!;
    expect(closedEdit.body).toMatchObject({ content: "**Priority vote** · closed. The results are below.", components: [] });
    expect(deps.fakeDiscord.messagesTo("chan-log").at(-1).content).toContain("**Priority vote** results");
    expect(deps.fakeDiscord.messagesTo("chan-tasks").length + deps.fakeDiscord.find("PATCH", /^\/channels\/chan-tasks\//).length).toBeGreaterThan(0);

    // Only once.
    deps.setNow("2026-12-08T10:15:00.000Z");
    expect(await closeDuePolls(deps)).toBe(0);
    expect((await getPoll(deps.db, 1))!.status).toBe("closed");
  });

  it("changes nothing when nobody voted", async () => {
    const deps = await openPoll();
    deps.setNow("2026-12-08T11:00:00.000Z");
    expect(await closeDuePolls(deps)).toBe(1);
    expect(await listBatchEvents(deps.db, "vote-1")).toHaveLength(0);
    expect(deps.fakeDiscord.messagesTo("chan-weekly").at(-1).content).toContain("Nobody voted, so no priorities changed.");
  });

  it("keeps the priority on a split vote", async () => {
    const deps = await openPoll();
    await recordVote(deps, 1, ALEX, "high", ["4"]);
    await recordVote(deps, 1, SAM, "low", ["4"]);
    deps.setNow("2026-12-08T11:00:00.000Z");
    await closeDuePolls(deps);
    expect(await getTask(deps.db, 4)).toMatchObject({ priority: "low" });
    expect(deps.fakeDiscord.messagesTo("chan-weekly").at(-1).content).toContain("#4 Print flyers: stays Low (1 high, 1 low, split vote)");
  });
});
