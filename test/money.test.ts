import { describe, expect, it } from "vitest";
import { listEntityEvents } from "../src/db/changelog";
import { upsertMember } from "../src/db/members";
import { channelKey, setSetting } from "../src/db/settings";
import { getExpense, parseMonth, parseSpentOn } from "../src/money/expenses";
import { settleCurrency, settleUp, splitByWeights, type Payment } from "../src/money/settle";
import { createProposals, getProposal } from "../src/proposals";
import { handleInteraction } from "../src/router";
import {
  ALEX,
  backgroundCollector,
  command,
  component,
  int,
  makeDeps,
  num,
  OUTSIDER,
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

const pay = (paidBy: string, cents: number, currency = "EUR"): Payment => ({ paidBy, cents, currency });

describe("settle-up maths", () => {
  it("splits totals into whole cents that add up", () => {
    expect(splitByWeights(1001, [50, 50])).toEqual([501, 500]);
    expect(splitByWeights(1000, [60, 40])).toEqual([600, 400]);
    expect(splitByWeights(1, [1, 1])).toEqual([1, 0]);
    expect(splitByWeights(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitByWeights(999, [70, 30]).reduce((a, b) => a + b)).toBe(999);
    expect(splitByWeights(500, [0, 0])).toEqual([0, 0]);
  });

  it("50/50: the one who paid less owes half the difference", () => {
    const s = settleCurrency("EUR", [pay(ALEX, 10000), pay(SAM, 2000)], [ALEX, SAM], [50, 50]);
    expect(s.total).toBe(12000);
    expect(s.balances).toEqual([
      { userId: ALEX, paid: 10000, share: 6000, net: 4000 },
      { userId: SAM, paid: 2000, share: 6000, net: -4000 },
    ]);
    expect(s.transfers).toEqual([{ from: SAM, to: ALEX, cents: 4000 }]);
  });

  it("60/40 uses each person's share", () => {
    const s = settleCurrency("EUR", [pay(SAM, 10000)], [ALEX, SAM], [60, 40]);
    expect(s.transfers).toEqual([{ from: ALEX, to: SAM, cents: 6000 }]);
  });

  it("is all square when payments match the split", () => {
    expect(settleCurrency("EUR", [pay(ALEX, 6000), pay(SAM, 4000)], [ALEX, SAM], [60, 40]).transfers).toEqual([]);
    expect(settleCurrency("EUR", [], [ALEX, SAM], [50, 50]).transfers).toEqual([]);
  });

  it("handles odd cents without losing any", () => {
    const s = settleCurrency("EUR", [pay(ALEX, 1001)], [ALEX, SAM], [50, 50]);
    expect(s.balances.map((b) => b.share)).toEqual([501, 500]);
    expect(s.transfers).toEqual([{ from: SAM, to: ALEX, cents: 500 }]);
  });

  it("settles each currency separately", () => {
    const result = settleUp([pay(ALEX, 1000, "EUR"), pay(SAM, 3000, "USD")], [ALEX, SAM], [50, 50]);
    expect(result.map((s) => [s.currency, s.transfers])).toEqual([
      ["EUR", [{ from: SAM, to: ALEX, cents: 500 }]],
      ["USD", [{ from: ALEX, to: SAM, cents: 1500 }]],
    ]);
  });

  it("gives someone outside the split a share of zero", () => {
    const s = settleCurrency("EUR", [pay(OUTSIDER, 1000)], [ALEX, SAM], [50, 50]);
    expect(s.transfers).toEqual([
      { from: ALEX, to: OUTSIDER, cents: 500 },
      { from: SAM, to: OUTSIDER, cents: 500 },
    ]);
  });
});

describe("expense input", () => {
  it("reads dates and months", () => {
    expect(parseSpentOn(undefined, "2026-12-04")).toEqual({ ok: true, value: "2026-12-04" });
    expect(parseSpentOn("yesterday", "2026-12-01")).toEqual({ ok: true, value: "2026-11-30" });
    expect(parseSpentOn("2026-12-05", "2026-12-04").ok).toBe(false); // future
    expect(parseSpentOn("2026-11-31", "2026-12-04").ok).toBe(false);
    expect(parseMonth(undefined, "2026-12-04")).toEqual({ ok: true, value: "2026-12" });
    expect(parseMonth("last", "2026-01-15")).toEqual({ ok: true, value: "2025-12" });
    expect(parseMonth("all", "2026-01-15")).toEqual({ ok: true, value: "all" });
    expect(parseMonth("2026-13", "2026-01-15").ok).toBe(false);
  });
});

async function run(deps: TestDeps, interaction: ReturnType<typeof command>) {
  const bg = backgroundCollector();
  const res = (await handleInteraction(interaction, deps, bg.waitUntil)) as any;
  await bg.flush();
  return res;
}

const add = (options: ReturnType<typeof str>[], extra: Parameters<typeof command>[2] = {}) => command("expense", [sub("add", options)], extra);

async function seed(deps: TestDeps) {
  await seedMembers(deps);
  await setSetting(deps.db, channelKey("expenses"), "chan-exp");
  await setSetting(deps.db, channelKey("changelog"), "chan-log");
}

describe("/expense", () => {
  it("adds an expense through the change log and posts it in #expenses", async () => {
    const deps = makeDeps();
    await seed(deps);
    const res = await run(
      deps,
      add([num("amount", 12.5), str("category", "Software"), str("note", "Figma"), userOpt("paid_by", SAM), str("date", "yesterday")], {
        resolved: resolvedMembers({ id: SAM, roles: [TEAM_ROLE], name: "Sam" }),
      }),
    );
    expect(res.data.content).toContain(`Logged expense #1 · 12.50 EUR · Software · paid by <@${SAM}> · Thu 3 Dec · “Figma”`);
    expect(res.data.components[0].components[0].custom_id).toMatch(/^undo:/);
    expect(await getExpense(deps.db, 1)).toMatchObject({ amountCents: 1250, currency: "EUR", paidBy: SAM, spentOn: "2026-12-03", createdBy: ALEX });
    expect((await listEntityEvents(deps.db, "expense", 1))[0]).toMatchObject({ action: "create", source: "command" });
    expect(deps.fakeDiscord.messagesTo("chan-exp")[0].content).toContain("💸 **Expense** #1 · 12.50 EUR");
    expect(deps.fakeDiscord.messagesTo("chan-log")[0].content).toContain("created expense #1 (12.50 EUR, Software)");
  });

  it("validates the payer, currency, date and category", async () => {
    const deps = makeDeps();
    await seed(deps);
    const base = [num("amount", 5), str("category", "Software"), str("note", "x")];
    expect(
      (await run(deps, add([...base, userOpt("paid_by", OUTSIDER)], { resolved: resolvedMembers({ id: OUTSIDER, roles: [], name: "Out" }) }))).data.content,
    ).toContain("isn't on the team");
    expect((await run(deps, add([...base, str("currency", "€")]))).data.content).toContain("three-letter code");
    expect((await run(deps, add([...base, str("date", "2027-01-01")]))).data.content).toBe("The date can't be in the future.");
    expect((await run(deps, add([num("amount", 5), str("category", "Snacks"), str("note", "x")]))).data.content).toContain("Pick one of the categories");
    expect((await run(deps, add([num("amount", 0.001), str("category", "Software"), str("note", "x")]))).data.content).toContain("between 0.01");
    const usd = await run(deps, add([...base, str("currency", "usd")]));
    expect(usd.data.content).toContain("5.00 USD");
  });

  it("lists by month, deletes, and undoes a delete", async () => {
    const deps = makeDeps();
    await seed(deps);
    await run(deps, add([num("amount", 10), str("category", "Hosting"), str("note", "Server"), str("date", "2026-11-20")]));
    await run(deps, add([num("amount", 20), str("category", "Software"), str("note", "Figma")]));
    await run(deps, add([num("amount", 5), str("category", "Software"), str("note", "Icons")]));

    const dec = await run(deps, command("expense", [sub("list")]));
    expect(dec.data.embeds[0].title).toBe("Expenses · December 2026 (2)");
    expect(dec.data.embeds[0].footer.text).toBe("Total: 25.00 EUR");
    const nov = await run(deps, command("expense", [sub("list", [str("month", "2026-11")])]));
    expect(nov.data.embeds[0].description).toContain("Server");

    const del = await run(deps, command("expense", [sub("delete", [int("id", 2)])]));
    expect(del.data.content).toContain("Deleted expense #2");
    expect(await getExpense(deps.db, 2)).toBeNull();
    expect(deps.fakeDiscord.messagesTo("chan-exp").at(-1).content).toContain("Expense #2 deleted");
    const undo = await run(deps, component(del.data.components[0].components[0].custom_id));
    expect(undo.data.content).toContain("restored expense #2");
    expect(await getExpense(deps.db, 2)).toMatchObject({ amountCents: 2000, note: "Figma" });
    expect((await run(deps, command("expense", [sub("delete", [int("id", 9)])]))).data.content).toBe("There's no expense #9.");
  });

  it("summarises by category and payer and says who owes whom", async () => {
    const deps = makeDeps();
    await seed(deps);
    const samPaid = { resolved: resolvedMembers({ id: SAM, roles: [TEAM_ROLE], name: "Sam" }) };
    await run(deps, add([num("amount", 100), str("category", "Hardware"), str("note", "Mic")]));
    await run(deps, add([num("amount", 20), str("category", "Software"), str("note", "Fonts"), userOpt("paid_by", SAM)], samPaid));
    await run(deps, add([num("amount", 30), str("category", "Software"), str("note", "Old"), str("date", "2026-11-02"), userOpt("paid_by", SAM)], samPaid));

    const month = await run(deps, command("expense", [sub("summary")]));
    const d = month.data.embeds[0].description as string;
    expect(month.data.embeds[0].title).toBe("Expense summary · December 2026");
    expect(d).toContain("**By category**\n• Hardware: 100.00 EUR\n• Software: 20.00 EUR");
    expect(d).toContain(`**By who paid**\n• <@${ALEX}>: 100.00 EUR\n• <@${SAM}>: 20.00 EUR`);
    expect(d).toContain("**Settle up** (split 50/50: Alex 50, Sam 50)");
    expect(d).toContain(`• <@${SAM}> owes <@${ALEX}> **40.00 EUR**`);

    const all = await run(deps, command("expense", [sub("summary", [str("month", "all")])]));
    expect(all.data.embeds[0].description).toContain(`• <@${SAM}> owes <@${ALEX}> **25.00 EUR**`);
  });

  it("uses EXPENSE_SPLIT in the order members first used the bot", async () => {
    const deps = makeDeps({ config: testConfig({ EXPENSE_SPLIT: "70/30" }) });
    await seed(deps);
    await run(deps, add([num("amount", 100), str("category", "Hardware"), str("note", "Mic")]));
    const d = (await run(deps, command("expense", [sub("summary")]))).data.embeds[0].description as string;
    expect(d).toContain("(split 70/30: Alex 70, Sam 30)");
    expect(d).toContain(`• <@${SAM}> owes <@${ALEX}> **30.00 EUR**`);
  });

  it("can't settle up until both members have used the bot", async () => {
    const deps = makeDeps();
    await upsertMember(deps.db, { userId: ALEX, name: "Alex" });
    await run(deps, add([num("amount", 10), str("category", "Hardware"), str("note", "Cable")]));
    const d = (await run(deps, command("expense", [sub("summary")]))).data.embeds[0].description as string;
    expect(d).toContain("needs both team members");
  });
});

describe("expense proposals", () => {
  it("Confirm logs the expense with source 'proposal' and posts it", async () => {
    const deps = makeDeps();
    await seed(deps);
    await createProposals(
      deps.db,
      "checkin",
      1,
      [{ kind: "expense", payload: { amountCents: 990, currency: "EUR", category: "Content", paidBy: SAM, note: "Stock photo", spentOn: "2026-12-02" } }],
      "2026-12-04T10:00:00.000Z",
    );
    const res = await run(deps, component("prop:ok:1", { user: ALEX }));
    expect(res.type).toBe(7);
    expect(await getExpense(deps.db, 1)).toMatchObject({ amountCents: 990, paidBy: SAM, createdBy: ALEX, note: "Stock photo" });
    expect((await listEntityEvents(deps.db, "expense", 1))[0]!.source).toBe("proposal");
    expect(deps.fakeDiscord.messagesTo("chan-exp")[0].content).toContain(`confirmed by <@${ALEX}>`);
    expect(await getProposal(deps.db, 1)).toMatchObject({ status: "confirmed", entityId: 1 });
  });

  it("refuses a proposal whose category no longer exists", async () => {
    const deps = makeDeps({ config: testConfig({ EXPENSE_CATEGORIES: "Software,Other" }) });
    await seed(deps);
    await createProposals(
      deps.db,
      "checkin",
      1,
      [{ kind: "expense", payload: { amountCents: 990, currency: "EUR", category: "Content", paidBy: SAM, note: "x", spentOn: "2026-12-02" } }],
      "2026-12-04T10:00:00.000Z",
    );
    const res = await run(deps, component("prop:ok:1"));
    expect(res.data.content).toBe('I couldn\'t save P1: "Content" is no longer one of our categories.');
    expect((await getProposal(deps.db, 1))!.status).toBe("pending");
    expect(await getExpense(deps.db, 1)).toBeNull();
  });
});

