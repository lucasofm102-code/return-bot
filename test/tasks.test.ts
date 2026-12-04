import { describe, expect, it } from "vitest";
import { listEntityEvents } from "../src/db/changelog";
import { channelKey, setSetting } from "../src/db/settings";
import { handleInteraction } from "../src/router";
import { getTask, listTasks, parseDueDate } from "../src/tasks/model";
import {
  ALEX,
  backgroundCollector,
  bool,
  command,
  component,
  int,
  makeDeps,
  OUTSIDER,
  resolvedMembers,
  SAM,
  seedMembers,
  str,
  sub,
  TEAM_ROLE,
  userOpt,
  type TestDeps,
} from "./helpers";

async function run(deps: TestDeps, interaction: ReturnType<typeof command>) {
  const bg = backgroundCollector();
  const res = (await handleInteraction(interaction, deps, bg.waitUntil)) as any;
  await bg.flush();
  return res;
}

async function setupChannels(deps: TestDeps) {
  await setSetting(deps.db, channelKey("tasks"), "chan-tasks");
  await setSetting(deps.db, channelKey("changelog"), "chan-log");
}

const samResolved = resolvedMembers({ id: SAM, roles: [TEAM_ROLE], name: "Sam" });

describe("task commands", () => {
  it("adds a task, logs it, posts to #changelog and refreshes the pinned board", async () => {
    const deps = makeDeps();
    await setupChannels(deps);
    const res = await run(
      deps,
      command("task", [sub("add", [str("title", "Redesign logo"), str("priority", "high"), str("due", "tomorrow"), userOpt("assignee", SAM)])], {
        resolved: samResolved,
      }),
    );
    expect(res.type).toBe(4);
    expect(res.data.flags).toBe(64);
    expect(res.data.content).toContain("#1 Redesign logo");
    expect(res.data.components[0].components[0].custom_id).toMatch(/^undo:\d+$/);

    const task = await getTask(deps.db, 1);
    expect(task).toMatchObject({ title: "Redesign logo", priority: "high", assigneeId: SAM, dueDate: "2026-12-05", createdBy: ALEX });
    const [event] = await listEntityEvents(deps.db, "task", 1);
    expect(event).toMatchObject({ action: "create", actor: ALEX, source: "command" });

    const log = deps.fakeDiscord.messagesTo("chan-log");
    expect(log).toHaveLength(1);
    expect(log[0].content).toContain(`<@${ALEX}>`);
    expect(log[0].content).toContain("created task #1");

    const board = deps.fakeDiscord.messagesTo("chan-tasks");
    expect(board).toHaveLength(1);
    expect(board[0].embeds[0].description).toContain("**High priority** (1)");
    expect(board[0].embeds[0].description).toContain(`#1 Redesign logo · <@${SAM}> · due Sat 5 Dec`);
    expect(deps.fakeDiscord.find("PUT", /^\/channels\/chan-tasks\/pins\//)).toHaveLength(1);
    expect(deps.fakeDiscord.dms(SAM)[0].content).toContain("assigned you");

    // The next change edits the same board message instead of posting a new one.
    await run(deps, command("task", [sub("start", [int("id", 1)])]));
    expect(deps.fakeDiscord.messagesTo("chan-tasks")).toHaveLength(1);
    expect(deps.fakeDiscord.find("PATCH", /^\/channels\/chan-tasks\/messages\//)).toHaveLength(1);
  });

  it("refuses assignees without the team role", async () => {
    const deps = makeDeps();
    const res = await run(
      deps,
      command("task", [sub("add", [str("title", "X"), userOpt("assignee", OUTSIDER)])], {
        resolved: resolvedMembers({ id: OUTSIDER, roles: [], name: "Outsider" }),
      }),
    );
    expect(res.data.content).toContain("isn't on the team");
    expect(await listTasks(deps.db, { status: "all" })).toHaveLength(0);
  });

  it("assigns to the caller by default, and to someone else with a DM", async () => {
    const deps = makeDeps();
    await run(deps, command("task", [sub("add", [str("title", "Invoice")])]));
    await run(deps, command("task", [sub("assign", [int("id", 1)])]));
    expect((await getTask(deps.db, 1))!.assigneeId).toBe(ALEX);
    await run(deps, command("task", [sub("assign", [int("id", 1), userOpt("user", SAM)])], { resolved: samResolved }));
    expect((await getTask(deps.db, 1))!.assigneeId).toBe(SAM);
    expect(deps.fakeDiscord.dms(SAM)).toHaveLength(1);
    const again = await run(deps, command("task", [sub("assign", [int("id", 1), userOpt("user", SAM)])], { resolved: samResolved }));
    expect(again.data.content).toContain("already assigned");
  });

  it("moves through start, block and done, keeping completed_at and blocked_by consistent", async () => {
    const deps = makeDeps();
    await run(deps, command("task", [sub("add", [str("title", "A")])]));
    await run(deps, command("task", [sub("add", [str("title", "B")])]));

    const start = await run(deps, command("task", [sub("start", [int("id", 1)])]));
    expect(start.data.content).toContain("status: open → in progress");
    expect((await getTask(deps.db, 1))!.assigneeId).toBe(ALEX); // starting an unassigned task takes it

    expect((await run(deps, command("task", [sub("block", [int("id", 1), str("by", "99")])]))).data.content).toContain("no task #99");
    expect((await run(deps, command("task", [sub("block", [int("id", 1), str("by", "#1")])]))).data.content).toContain("can't block itself");
    await run(deps, command("task", [sub("block", [int("id", 1), str("by", "2")])]));
    expect(await getTask(deps.db, 1)).toMatchObject({ status: "blocked", blockedBy: "#2" });

    await run(deps, command("task", [sub("done", [int("id", 1)])]));
    const done = await getTask(deps.db, 1);
    expect(done).toMatchObject({ status: "done", blockedBy: null });
    expect(done!.completedAt).toBe("2026-12-04T10:00:00.000Z");
    expect((await run(deps, command("task", [sub("done", [int("id", 1)])]))).data.content).toContain("already done");

    await run(deps, command("task", [sub("start", [int("id", 1)])]));
    expect(await getTask(deps.db, 1)).toMatchObject({ status: "in_progress", completedAt: null });
  });

  it("edits details and validates dates", async () => {
    const deps = makeDeps();
    await run(deps, command("task", [sub("add", [str("title", "A"), str("group", "Acme")])]));
    expect((await run(deps, command("task", [sub("edit", [int("id", 1), str("due", "someday")])]))).data.content).toContain("couldn't read");
    await run(deps, command("task", [sub("edit", [int("id", 1), str("title", "A2"), str("priority", "low"), str("due", "2026-12-24"), str("group", "none")])]));
    expect(await getTask(deps.db, 1)).toMatchObject({ title: "A2", priority: "low", dueDate: "2026-12-24", groupLabel: null });
    expect((await run(deps, command("task", [sub("edit", [int("id", 1)])]))).data.content).toContain("Tell me what to change");
    expect((await run(deps, command("task", [sub("edit", [int("id", 7), str("title", "x")])]))).data.content).toContain("no task #7");
  });

  it("lists tasks with filters", async () => {
    const deps = makeDeps();
    await seedMembers(deps);
    await run(deps, command("task", [sub("add", [str("title", "Mine high"), str("priority", "high"), userOpt("assignee", ALEX)])]));
    await run(deps, command("task", [sub("add", [str("title", "Sam low"), str("priority", "low"), userOpt("assignee", SAM)])], { resolved: samResolved }));
    await run(deps, command("task", [sub("add", [str("title", "Done one")])]));
    await run(deps, command("task", [sub("done", [int("id", 3)])]));

    const all = await run(deps, command("tasks"));
    expect(all.data.embeds[0].title).toContain("Tasks (2)");
    const mine = await run(deps, command("tasks", [bool("mine", true)]));
    expect(mine.data.embeds[0].description).toContain("Mine high");
    expect(mine.data.embeds[0].description).not.toContain("Sam low");
    const done = await run(deps, command("tasks", [str("status", "done")]));
    expect(done.data.embeds[0].description).toContain("Done one");
    const low = await run(deps, command("tasks", [str("priority", "low")]));
    expect(low.data.embeds[0].title).toContain("Tasks (1)");
  });

  it("shows a task and its history", async () => {
    const deps = makeDeps();
    await run(deps, command("task", [sub("add", [str("title", "Pitch deck"), str("description", "For Acme")])]));
    await run(deps, command("task", [sub("done", [int("id", 1)])]));
    const show = await run(deps, command("task", [sub("show", [int("id", 1)])]));
    expect(show.data.embeds[0].title).toBe("#1 Pitch deck");
    expect(show.data.embeds[0].fields.find((f: any) => f.name === "Status").value).toBe("Done");
    const history = await run(deps, command("history", [int("task", 1)]));
    expect(history.data.content).toContain("created task #1");
    expect(history.data.content).toContain("status: open → done");
    expect(history.data.content).toMatch(/<t:\d+:f>/);
  });
});

describe("undo from Discord", () => {
  it("undoes with /undo and with the Undo button, and refuses unsafe undos", async () => {
    const deps = makeDeps();
    await setupChannels(deps);
    await run(deps, command("task", [sub("add", [str("title", "A")])]));
    const startReply = await run(deps, command("task", [sub("start", [int("id", 1)])]));
    const startEvent = Number(startReply.data.components[0].components[0].custom_id.split(":")[1]);
    const doneReply = await run(deps, command("task", [sub("done", [int("id", 1)])]));
    const doneEvent = Number(doneReply.data.components[0].components[0].custom_id.split(":")[1]);

    const conflict = await run(deps, command("undo", [int("event", startEvent)]));
    expect(conflict.data.content).toContain(`E${doneEvent}`);

    const viaButton = await run(deps, component(`undo:${doneEvent}`));
    expect(viaButton.data.content).toContain(`undid E${doneEvent}`);
    expect((await getTask(deps.db, 1))!.status).toBe("in_progress");

    const twice = await run(deps, component(`undo:${doneEvent}`));
    expect(twice.data.content).toContain("already undone");
    expect((await run(deps, command("undo", [int("event", 999)]))).data.content).toContain("no change E999");

    const log = deps.fakeDiscord.messagesTo("chan-log").map((m) => m.content);
    expect(log.at(-1)).toContain("**undo**");
  });
});

describe("due dates", () => {
  const today = "2026-12-04"; // a Friday
  it.each([
    ["2026-12-24", "2026-12-24"],
    ["today", today],
    ["tomorrow", "2026-12-05"],
    ["monday", "2026-12-07"],
    ["fri", today],
    ["in 3 days", "2026-12-07"],
    ["+10", "2026-12-14"],
    ["none", null],
  ])("reads %s", (input, expected) => {
    expect(parseDueDate(input, today)).toEqual({ ok: true, value: expected });
  });

  it("rejects nonsense", () => {
    expect(parseDueDate("2026-02-30", today).ok).toBe(false);
    expect(parseDueDate("soonish", today).ok).toBe(false);
  });
});
