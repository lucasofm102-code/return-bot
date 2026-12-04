import { describe, expect, it } from "vitest";
import { listEntityEvents } from "../src/db/changelog";
import { channelKey, setSetting } from "../src/db/settings";
import { getDecision } from "../src/decisions/model";
import { createProposals, getProposal } from "../src/proposals";
import { handleInteraction } from "../src/router";
import { addTask } from "../src/tasks/model";
import { ALEX, backgroundCollector, bool, command, component, int, makeDeps, SAM, seedMembers, str, sub, type TestDeps } from "./helpers";

async function run(deps: TestDeps, interaction: ReturnType<typeof command>) {
  const bg = backgroundCollector();
  const res = (await handleInteraction(interaction, deps, bg.waitUntil)) as any;
  await bg.flush();
  return res;
}

async function seed(deps: TestDeps) {
  await seedMembers(deps);
  await setSetting(deps.db, channelKey("decisions"), "chan-dec");
  await setSetting(deps.db, channelKey("changelog"), "chan-log");
  await setSetting(deps.db, channelKey("tasks"), "chan-tasks");
  await addTask(deps.db, { title: "Pricing page" }, { actor: ALEX, source: "command", batchId: "seed", at: "2026-12-01T00:00:00.000Z" });
}

describe("decisions", () => {
  it("/decide records a decision, posts it in #decisions, and can be undone", async () => {
    const deps = makeDeps();
    await seed(deps);
    expect((await run(deps, command("decide", [str("text", "x"), int("task", 9)]))).data.content).toBe("There's no task #9.");

    const res = await run(deps, command("decide", [str("text", "We charge per project, not per hour"), int("task", 1)]));
    expect(res.data.content).toContain("Recorded decision #1");
    expect(await getDecision(deps.db, 1)).toMatchObject({ text: "We charge per project, not per hour", taskId: 1, status: "active", createdBy: ALEX });
    expect(deps.fakeDiscord.messagesTo("chan-dec")[0].content).toBe(
      `🧭 **Decision #1** recorded by <@${ALEX}> (task #1)\n> We charge per project, not per hour`,
    );
    expect(deps.fakeDiscord.messagesTo("chan-log")[0].content).toContain("created decision #1");
    // Decisions don't touch the task board.
    expect(deps.fakeDiscord.messagesTo("chan-tasks")).toHaveLength(0);

    await run(deps, component(res.data.components[0].components[0].custom_id));
    expect(await getDecision(deps.db, 1)).toBeNull();
  });

  it("/decision revoke keeps the decision, marked revoked with the reason", async () => {
    const deps = makeDeps();
    await seed(deps);
    await run(deps, command("decide", [str("text", "Use Figma for everything")]));
    deps.setNow("2026-12-05T09:00:00.000Z");
    const res = await run(deps, command("decision", [sub("revoke", [int("id", 1), str("reason", "Too expensive")])], { user: SAM }));
    expect(res.data.content).toContain("Revoked decision #1");
    expect(await getDecision(deps.db, 1)).toMatchObject({
      text: "Use Figma for everything",
      status: "revoked",
      revokedReason: "Too expensive",
      revokedBy: SAM,
      revokedAt: "2026-12-05T09:00:00.000Z",
    });
    expect((await listEntityEvents(deps.db, "decision", 1)).map((e) => e.action)).toEqual(["create", "update"]);
    expect(deps.fakeDiscord.messagesTo("chan-dec").at(-1).content).toContain(`↩️ **Decision #1 revoked** by <@${SAM}>: Too expensive`);

    const again = await run(deps, command("decision", [sub("revoke", [int("id", 1), str("reason", "x")])]));
    expect(again.data.content).toBe("Decision #1 was already revoked: Too expensive.");
    expect((await run(deps, command("decision", [sub("revoke", [int("id", 7), str("reason", "x")])]))).data.content).toBe("There's no decision #7.");

    // Undoing the revoke makes it active again.
    await run(deps, component(res.data.components[0].components[0].custom_id));
    expect(await getDecision(deps.db, 1)).toMatchObject({ status: "active", revokedReason: null });
  });

  it("/decisions lists the newest first, searches, and hides revoked ones unless asked", async () => {
    const deps = makeDeps();
    await seed(deps);
    for (const text of ["Hire a freelancer for video", "Raise the day rate to 600", "Stop taking 50% discount_jobs", "Move hosting to Cloudflare"]) {
      await run(deps, command("decide", [str("text", text)]));
    }
    await run(deps, command("decision", [sub("revoke", [int("id", 1), str("reason", "Budget")])]));

    const last = await run(deps, command("decisions", [int("last", 2)]));
    expect(last.data.embeds[0].title).toBe("Last 2 decisions (2)");
    const lines = (last.data.embeds[0].description as string).split("\n");
    expect(lines[0]).toContain("#4 · 2026-12-04 · Move hosting to Cloudflare");
    expect(lines[1]).toContain("#3");

    const search = await run(deps, command("decisions", [str("search", "day rate")]));
    expect(search.data.embeds[0].description).toContain("Raise the day rate to 600");
    expect(search.data.embeds[0].description).not.toContain("Cloudflare");

    // % and _ are matched literally.
    const literal = await run(deps, command("decisions", [str("search", "50% discount_")]));
    expect(literal.data.embeds[0].title).toContain("(1)");

    const hidden = await run(deps, command("decisions", [str("search", "freelancer")]));
    expect(hidden.data.embeds[0].description).toBe("No decisions found.");
    const shown = await run(deps, command("decisions", [str("search", "freelancer"), bool("include_revoked", true)]));
    expect(shown.data.embeds[0].description).toContain("~~#1");
    expect(shown.data.embeds[0].description).toContain("revoked: Budget");
  });

  it("Confirm on a decision proposal records it with source 'proposal'", async () => {
    const deps = makeDeps();
    await seed(deps);
    await createProposals(
      deps.db,
      "checkin",
      1,
      [
        { kind: "decision", payload: { text: "Launch on Monday", taskId: 1 } },
        { kind: "decision", payload: { text: "Linked to a deleted task", taskId: 42 } },
      ],
      "2026-12-04T10:00:00.000Z",
    );
    const res = await run(deps, component("prop:ok:1", { user: SAM }));
    expect(res.type).toBe(7);
    expect(await getDecision(deps.db, 1)).toMatchObject({ text: "Launch on Monday", taskId: 1, createdBy: SAM });
    expect((await listEntityEvents(deps.db, "decision", 1))[0]!.source).toBe("proposal");
    expect(deps.fakeDiscord.messagesTo("chan-dec")[0].content).toContain(`confirmed by <@${SAM}>`);
    expect(await getProposal(deps.db, 1)).toMatchObject({ status: "confirmed", entityId: 1 });

    const missing = await run(deps, component("prop:ok:2"));
    expect(missing.data.content).toBe("I couldn't save P2: task #42 no longer exists.");
    expect((await getProposal(deps.db, 2))!.status).toBe("pending");
  });
});
