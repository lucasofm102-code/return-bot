import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, parseExpenseSplit } from "../src/config";
import { customId, parseCustomId } from "../src/discord/custom-id";
import { chunkLines, fitLines, truncate } from "../src/discord/limits";
import { testConfig } from "./helpers";

describe("configuration", () => {
  it("parses the defaults", () => {
    const config = testConfig();
    expect(config).toMatchObject({ weeklyDay: 1, voteHours: 24, currency: "EUR", expenseSplit: [50, 50] });
    expect(config.expenseCategories).toEqual(["Software", "Hosting", "Hardware", "Content", "Marketing", "Other"]);
  });

  it("lists every problem at once", () => {
    try {
      loadConfig({ GUILD_ID: "", TIMEZONE: "Mars/Olympus", CHECKIN_TIME: "25:00", WEEKLY_DAY: "Funday" });
      throw new Error("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const problems = (err as ConfigError).problems.join("\n");
      expect(problems).toContain("GUILD_ID");
      expect(problems).toContain("TIMEZONE");
      expect(problems).toContain("CHECKIN_TIME");
      expect(problems).toContain("WEEKLY_DAY");
    }
  });

  it("parses expense splits", () => {
    expect(parseExpenseSplit("60/40")).toEqual([60, 40]);
    expect(parseExpenseSplit("50 / 50")).toEqual([50, 50]);
    expect(parseExpenseSplit("50")).toBeNull();
    expect(parseExpenseSplit("-1/2")).toBeNull();
  });
});

describe("Discord limits", () => {
  it("truncates with an ellipsis", () => {
    expect(truncate("hello world", 5)).toBe("hell…");
    expect(truncate("hi", 5)).toBe("hi");
  });

  it("packs lines into chunks without splitting them", () => {
    const lines = Array.from({ length: 10 }, (_, i) => `line ${i} ${"x".repeat(40)}`);
    const chunks = chunkLines(lines, 120);
    expect(chunks.every((c) => c.length <= 120)).toBe(true);
    expect(chunks.join("\n")).toBe(lines.join("\n"));
  });

  it("fits lines and says how many were left out", () => {
    const lines = Array.from({ length: 100 }, (_, i) => `#${i} some task title`);
    const text = fitLines(lines, 200, (n) => `…and ${n} more`);
    expect(text.length).toBeLessThanOrEqual(200);
    const shown = text.split("\n").filter((l) => l.startsWith("#")).length;
    expect(text).toContain(`…and ${100 - shown} more`);
    expect(fitLines(["a", "b"], 200, (n) => `${n} more`)).toBe("a\nb");
  });

  it("encodes buttons statelessly in custom_id", () => {
    expect(customId("undo", 41)).toBe("undo:41");
    expect(parseCustomId("vote:3:high")).toEqual({ action: "vote", args: ["3", "high"] });
    expect(() => customId("x", "a:b")).toThrow();
    expect(() => customId("x", "y".repeat(120))).toThrow();
  });
});
