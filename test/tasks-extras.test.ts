import { describe, expect, it } from "vitest";
import { openByPersonData, openByPriorityData, openedClosedData } from "../src/charts-data";
import { decodeChartUrl } from "../src/charts";
import { commandDefinitions } from "../src/commands/definitions";
import { listEntityEvents } from "../src/db/changelog";
import { listMembers } from "../src/db/members";
import { channelKey, getSetting, setSetting } from "../src/db/settings";
import { ApplicationCommandOptionType as O } from "../src/discord/constants";
import { sendDueTomorrowReminders } from "../src/reminders";
import { handleInteraction } from "../src/router";
import { runSetup } from "../src/handlers/setup";
import { BOARD_SETTING, MAX_PAGES, refreshBoard, renderBoard } from "../src/tasks/board";
import { parseImport } from "../src/tasks/import";
import { addTask, changeTask, getTask, listTasks, type Task } from "../src/tasks/model";
import {
  ALEX,
  backgroundCollector,
  command,
  makeDeps,
  modalSubmit,
  resolvedMembers,
  SAM,
  seedMembers,
  str,
  sub,
  TEAM_ROLE,
  testConfig,
  userOpt,
  type TestDeps,
} from "./helpers";

const meta = (at = "2026-12-04T10:00:00.000Z") => ({ actor: ALEX, source: "command" as const, batchId: `t-${Math.random()}`, at });

function fakeTask(id: number, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `Task number ${id}`,
    description: null,
    assigneeId: null,
    priority: "medium",
    status: "open",
    dueDate: null,
    blockedBy: null,
    groupLabel: null,
    createdBy: ALEX,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    completedAt: null,
    version: 1,
    ...overrides,
  };
}

async function run(deps: TestDeps, interaction: ReturnType<typeof command>) {
  const bg = backgroundCollector();
  const res = (await handleInteraction(interaction, deps, bg.waitUntil)) as any;
  await bg.flush();
  return res;
}

describe("task board", () => {
  it("groups open tasks by priority and leaves out done ones", () => {
    const pages = renderBoard(
      [
        fakeTask(1, { priority: "low" }),
        fakeTask(2, { priority: "high", assigneeId: SAM, dueDate: "2026-12-01" }),
        fakeTask(3, { status: "done" }),
        fakeTask(4, { status: "blocked", blockedBy: "#2" }),
      ],
      "2026-12-04",
    );
    expect(pages).toHaveLength(1);
    const text = pages[0]!;
    expect(text.indexOf("**High priority** (1)")).toBeLessThan(text.indexOf("**Medium priority** (1)"));
    expect(text.indexOf("**Medium priority** (1)")).toBeLessThan(text.indexOf("**Low priority** (1)"));
    expect(text).toContain(`#2 Task number 2 · <@${SAM}> · **overdue** Tue 1 Dec`);
    expect(text).toContain("⛔ #4 Task number 4 · unassigned · no due date · blocked by #2");
    expect(text).not.toContain("#3 ");
  });

  it("says so when nothing is open", () => {
    expect(renderBoard([fakeTask(1, { status: "done" })], "2026-12-04")).toEqual(["No open tasks. 🎉"]);
  });

  it("splits long boards into pages under the embed limit and summarises the rest", () => {
    const many = Array.from({ length: 400 }, (_, i) => fakeTask(i + 1, { title: "A fairly long task title that takes up room ".repeat(2) }));
    const pages = renderBoard(many, "2026-12-04");
    expect(pages).toHaveLength(MAX_PAGES);
    for (const p of pages) expect(p.length).toBeLessThanOrEqual(4096);
    const last = pages.at(-1)!;
    const match = /…and (\d+) more\. Use \/tasks to see everything\./.exec(last);
    expect(match).not.toBeNull();
    const shown = pages.join("\n").split("\n").filter((l) => /^#\d+ /.test(l)).length;
    expect(shown + Number(match![1])).toBe(400);
  });

  it("re-posts the board if someone deleted the pinned message, and removes extra pages", async () => {
    const deps = makeDeps();
    await setSetting(deps.db, channelKey("tasks"), "chan-tasks");
    await setSetting(deps.db, BOARD_SETTING, JSON.stringify(["old-1", "old-2"]));
    await addTask(deps.db, { title: "Only task" }, meta());
    deps.fakeDiscord.on((req) =>
      req.method === "PATCH" && req.path === "/channels/chan-tasks/messages/old-1"
        ? new Response(JSON.stringify({ message: "Unknown Message", code: 10008 }), { status: 404 })
        : undefined,
    );
    await refreshBoard(deps);
    expect(deps.fakeDiscord.messagesTo("chan-tasks")).toHaveLength(1);
    expect(deps.fakeDiscord.find("DELETE", /^\/channels\/chan-tasks\/messages\/old-2$/)).toHaveLength(1);
    const saved = JSON.parse((await getSetting(deps.db, BOARD_SETTING))!);
    expect(saved).toHaveLength(1);
    expect(saved[0]).not.toBe("old-1");
  });

  it("does nothing before /setup", async () => {
    const deps = makeDeps();
    await refreshBoard(deps);
    expect(deps.fakeDiscord.requests).toHaveLength(0);
  });
});

describe("import parser", () => {
  const members = [
    { userId: ALEX, name: "Alex", firstSeenAt: "", lastSeenAt: "" },
    { userId: SAM, name: "Sam Rivera", firstSeenAt: "", lastSeenAt: "" },
  ];

  it("reads markers, checkboxes and mentions", () => {
    const { tasks, warnings } = parseImport(
      [
        "- Redesign homepage !high @Sam due:2026-12-20 group:Website",
        "* [ ] Send invoice due:friday",
        "1. [x] Buy domain [low]",
        `  Call the printer <@${ALEX}> group:"Print shop"`,
        "",
        "- @Nobody",
        "- Ask accountant @Jordan due:whenever",
      ].join("\n"),
      members,
      "2026-12-04",
    );
    expect(tasks).toEqual([
      { title: "Redesign homepage", priority: "high", assigneeId: SAM, dueDate: "2026-12-20", groupLabel: "Website", status: "open" },
      { title: "Send invoice", priority: "medium", assigneeId: null, dueDate: "2026-12-04", groupLabel: null, status: "open" },
      { title: "Buy domain", priority: "low", assigneeId: null, dueDate: null, groupLabel: null, status: "done" },
      { title: "Call the printer", priority: "medium", assigneeId: ALEX, dueDate: null, groupLabel: "Print shop", status: "open" },
      { title: "Ask accountant", priority: "medium", assigneeId: null, dueDate: null, groupLabel: null, status: "open" },
    ]);
    expect(warnings).toEqual([
      'Line 6: "@Nobody" isn\'t a known team member, left unassigned.',
      "Line 6: no title, skipped.",
      'Line 7: ignored due date "whenever".',
      'Line 7: "@Jordan" isn\'t a known team member, left unassigned.',
    ]);
  });

  it("caps an import at 100 tasks", () => {
    const text = Array.from({ length: 120 }, (_, i) => `- Task ${i}`).join("\n");
    const { tasks, warnings } = parseImport(text, members, "2026-12-04");
    expect(tasks).toHaveLength(100);
    expect(warnings).toContain("Only the first 100 tasks were imported.");
  });

  it("imports through the modal, with source 'import' in the change log", async () => {
    const deps = makeDeps();
    await seedMembers(deps);
    await setSetting(deps.db, channelKey("changelog"), "chan-log");
    const open = await run(deps, command("admin", [sub("import")]));
    expect(open.type).toBe(9);
    expect(open.data.custom_id).toBe("admin-import");

    const res = await run(deps, modalSubmit("admin-import", { tasks: "- First !high @Sam\n- [x] Second" }));
    expect(res.type).toBe(5);
    const tasks = await listTasks(deps.db, { status: "all" });
    expect(tasks.map((t) => [t.title, t.priority, t.assigneeId, t.status])).toEqual([
      ["First", "high", SAM, "open"],
      ["Second", "medium", null, "done"],
    ]);
    expect((await listEntityEvents(deps.db, "task", 1))[0]!.source).toBe("import");
    expect(deps.fakeDiscord.originalEdits()[0].content).toContain("Imported 2 task(s)");
    expect(deps.fakeDiscord.messagesTo("chan-log")[0].content).toContain("**Import**");
  });
});

describe("/setup", () => {
  it("finds existing channels and creates the rest", async () => {
    const deps = makeDeps();
    deps.fakeDiscord.on((req) => {
      if (req.method === "GET" && req.path.endsWith("/channels")) {
        return Response.json([
          { id: "c-tasks", name: "tasks", type: 0 },
          { id: "voice", name: "notes", type: 2 }, // a voice channel with the same name doesn't count
        ]);
      }
      if (req.method === "POST" && req.path.endsWith("/channels")) return Response.json({ id: `new-${req.body.name}`, name: req.body.name, type: 0 });
      return undefined;
    });
    const outcome = await runSetup(deps);
    expect(outcome.found).toEqual(["tasks"]);
    expect(outcome.created).toEqual(["check-in", "weekly", "decisions", "expenses", "notes", "changelog"]);
    expect(outcome.missing).toEqual([]);
    expect(await getSetting(deps.db, channelKey("tasks"))).toBe("c-tasks");
    expect(await getSetting(deps.db, channelKey("notes"))).toBe("new-notes");
  });

  it("stops creating channels without Manage Channels and lists what's missing", async () => {
    const deps = makeDeps();
    deps.fakeDiscord.on((req) => {
      if (req.method === "GET" && req.path.endsWith("/channels")) return Response.json([{ id: "c-weekly", name: "weekly", type: 0 }]);
      if (req.method === "POST" && req.path.endsWith("/channels")) return Response.json({ message: "Missing Permissions", code: 50013 }, { status: 403 });
      return undefined;
    });
    const res = await run(deps, command("setup"));
    expect(res.type).toBe(5);
    expect(deps.fakeDiscord.find("POST", /^\/guilds\/[^/]+\/channels$/)).toHaveLength(1);
    const reply = deps.fakeDiscord.originalEdits()[0].content as string;
    expect(reply).toContain("✅ Found: #weekly");
    expect(reply).toContain("❌ Missing: #check-in, #tasks, #decisions, #expenses, #notes, #changelog");
    expect(reply).toContain("Manage Channels");
  });
});

describe("due-tomorrow reminders", () => {
  it("DMs each assignee once with their open tasks due tomorrow", async () => {
    const deps = makeDeps();
    await addTask(deps.db, { title: "Alex 1", assigneeId: ALEX, dueDate: "2026-12-05" }, meta());
    await addTask(deps.db, { title: "Alex 2", assigneeId: ALEX, dueDate: "2026-12-05" }, meta());
    await addTask(deps.db, { title: "Sam later", assigneeId: SAM, dueDate: "2026-12-06" }, meta());
    await addTask(deps.db, { title: "Nobody", dueDate: "2026-12-05" }, meta());
    const { task: finished } = await addTask(deps.db, { title: "Sam done", assigneeId: SAM, dueDate: "2026-12-05" }, meta());
    await changeTask(deps.db, finished, { status: "done" }, meta());

    expect(await sendDueTomorrowReminders(deps, "2026-12-04")).toBe(1);
    const dms = deps.fakeDiscord.dms(ALEX);
    expect(dms).toHaveLength(1);
    expect(dms[0].content).toBe("⏰ Due tomorrow (Sat 5 Dec):\n• #1 Alex 1\n• #2 Alex 2");
    expect(deps.fakeDiscord.dms(SAM)).toHaveLength(0);
  });
});

describe("/graph and chart data", () => {
  it("counts open tasks by person and priority", async () => {
    const deps = makeDeps();
    await seedMembers(deps);
    await addTask(deps.db, { title: "a", assigneeId: ALEX, priority: "high" }, meta());
    await addTask(deps.db, { title: "b", assigneeId: ALEX }, meta());
    await addTask(deps.db, { title: "c" }, meta());
    const { task } = await addTask(deps.db, { title: "d", assigneeId: SAM }, meta());
    await changeTask(deps.db, task, { status: "done" }, meta());

    expect(await openByPersonData(deps)).toEqual([
      { label: "Alex", value: 2 },
      { label: "Sam", value: 0 },
      { label: "Unassigned", value: 1 },
    ]);
    expect(await openByPriorityData(deps)).toEqual({ high: 1, medium: 2, low: 0 });
  });

  it("buckets opened and closed tasks by local week", async () => {
    const deps = makeDeps();
    // Sunday 29 Nov 23:30 UTC is still Sunday in Lisbon (winter, UTC+0): previous week.
    await addTask(deps.db, { title: "old" }, meta("2026-11-29T23:30:00.000Z"));
    const { task } = await addTask(deps.db, { title: "new" }, meta("2026-11-30T09:00:00.000Z"));
    await changeTask(deps.db, task, { status: "done" }, meta("2026-12-03T09:00:00.000Z"));
    const points = await openedClosedData(deps);
    expect(points).toHaveLength(8);
    expect(points.at(-1)).toEqual({ label: "30 Nov", opened: 1, closed: 1 });
    expect(points.at(-2)).toEqual({ label: "23 Nov", opened: 1, closed: 0 });
  });

  it("posts a chart that carries counts and labels only, never task titles", async () => {
    const deps = makeDeps();
    await seedMembers(deps);
    await addTask(deps.db, { title: "Secret client project", assigneeId: SAM }, meta());
    const res = await run(deps, command("graph", [str("chart", "open_by_person")]));
    expect(res.type).toBe(4);
    expect(res.data.flags).toBeUndefined();
    const url = res.data.embeds[0].image.url as string;
    expect(url).toMatch(/^https:\/\/quickchart\.io\/chart\?/);
    expect(decodeURIComponent(url)).not.toContain("Secret");
    const chart = decodeChartUrl(url) as any;
    expect(chart.data.labels).toEqual(["Alex", "Sam"]);
    expect(chart.data.datasets[0].data).toEqual([0, 1]);
  });
});

describe("/admin run", () => {
  it("runs the check-in job by hand (sends due-tomorrow reminders)", async () => {
    const deps = makeDeps();
    await addTask(deps.db, { title: "Tomorrow", assigneeId: SAM, dueDate: "2026-12-05" }, meta());
    const res = await run(deps, command("admin", [sub("run", [str("job", "checkin")])]));
    expect(res.type).toBe(5);
    expect(deps.fakeDiscord.dms(SAM)).toHaveLength(1);
    expect(deps.fakeDiscord.originalEdits()[0].content).toContain("Started the **checkin** job");
  });
});

describe("team members", () => {
  it("records a team member the first time they're picked as an assignee", async () => {
    const deps = makeDeps();
    await run(
      deps,
      command("task", [sub("add", [str("title", "x"), userOpt("assignee", SAM)])], {
        resolved: resolvedMembers({ id: SAM, roles: [TEAM_ROLE], name: "Sam" }),
      }),
    );
    expect((await listMembers(deps.db)).map((m) => [m.userId, m.name])).toEqual([
      [ALEX, "Alex"],
      [SAM, "Sam"],
    ]);
    expect((await getTask(deps.db, 1))!.assigneeId).toBe(SAM);
  });
});

describe("command definitions", () => {
  const defs = commandDefinitions({ expenseCategories: testConfig().expenseCategories });

  it("stay within Discord's limits", () => {
    expect(defs.length).toBeLessThanOrEqual(100);
    const names = new Set<string>();
    const check = (o: any, depth: number) => {
      expect(o.name).toMatch(/^[-_a-z0-9]{1,32}$/);
      expect(o.description.length).toBeGreaterThan(0);
      expect(o.description.length).toBeLessThanOrEqual(100);
      const options = o.options ?? [];
      expect(options.length).toBeLessThanOrEqual(25);
      let seenOptional = false;
      for (const child of options) {
        if (child.type === O.Subcommand || child.type === O.SubcommandGroup) {
          check(child, depth + 1);
          continue;
        }
        if (!child.required) seenOptional = true;
        else expect(seenOptional, `${o.name}.${child.name} is required after an optional option`).toBe(false);
        check(child, depth + 1);
        for (const c of child.choices ?? []) expect(c.name.length).toBeLessThanOrEqual(100);
        expect((child.choices ?? []).length).toBeLessThanOrEqual(25);
      }
    };
    for (const d of defs) {
      expect(names.has(d.name)).toBe(false);
      names.add(d.name);
      check(d, 0);
      expect((d as any).contexts).toEqual([0]);
    }
    expect(JSON.stringify(defs).length).toBeLessThan(100_000);
  });

  it("includes the task commands", () => {
    expect(defs.map((d) => d.name)).toEqual(expect.arrayContaining(["task", "tasks", "history", "undo", "setup", "admin", "graph"]));
  });
});
