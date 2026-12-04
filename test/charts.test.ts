import { describe, expect, it } from "vitest";
import {
  decodeChartUrl,
  openByPersonChart,
  openByPriorityChart,
  openedVsClosedChart,
  spendingByCategoryChart,
} from "../src/charts";

describe("chart URLs", () => {
  it("builds a QuickChart link with agency colours", () => {
    const url = openByPersonChart([
      { label: "Alex", value: 3 },
      { label: "Sam", value: 5 },
    ]);
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://quickchart.io/chart");
    expect(parsed.searchParams.get("bkg")).toBe("#0E0E10");
    expect(parsed.searchParams.get("v")).toBe("4");
    const config = decodeChartUrl(url);
    expect(config.type).toBe("bar");
    expect(config.data.labels).toEqual(["Alex", "Sam"]);
    expect(config.data.datasets[0]!.data).toEqual([3, 5]);
    expect(config.data.datasets[0]!.backgroundColor).toBe("#C98B8B");
    expect(JSON.stringify(config.options)).toContain("#F3EDE6");
  });

  it("charts open tasks by priority in a fixed order", () => {
    const config = decodeChartUrl(openByPriorityChart({ high: 2, medium: 0, low: 7 }));
    expect(config.data.labels).toEqual(["High", "Medium", "Low"]);
    expect(config.data.datasets[0]!.data).toEqual([2, 0, 7]);
  });

  it("charts opened vs closed as two series", () => {
    const weeks = Array.from({ length: 8 }, (_, i) => ({ label: `W${i + 42}`, opened: i, closed: 8 - i }));
    const config = decodeChartUrl(openedVsClosedChart(weeks));
    expect(config.type).toBe("line");
    expect(config.data.datasets.map((d) => d.label)).toEqual(["Opened", "Closed"]);
    expect(config.data.datasets[1]!.data).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
    expect(config.data.labels).toHaveLength(8);
  });

  it("charts spending rounded to cents", () => {
    const config = decodeChartUrl(spendingByCategoryChart([{ label: "Software", value: 12.345 }], "EUR", "this month"));
    expect(config.data.datasets[0]!.data).toEqual([12.35]);
    expect(JSON.stringify(config.options)).toContain("EUR");
  });

  it("carries only labels and counts", () => {
    const url = openByPersonChart([{ label: "Alex", value: 1 }]);
    const config = decodeChartUrl(url);
    // Nothing but labels, numbers, colours and fixed chart text ends up in the link.
    expect(Object.keys(config.data)).toEqual(["labels", "datasets"]);
    expect(Object.keys(config.data.datasets[0]!).sort()).toEqual(["backgroundColor", "borderColor", "data", "label"]);
  });

  it("stays short enough for an embed image URL and handles empty data", () => {
    const url = spendingByCategoryChart([], "EUR", "this month");
    expect(decodeChartUrl(url).data.labels).toEqual(["none yet"]);
    expect(url.length).toBeLessThan(2048);
  });

  it("shortens long labels", () => {
    const config = decodeChartUrl(openByPersonChart([{ label: "A very long display name for someone", value: 1 }]));
    expect(config.data.labels[0]!.length).toBeLessThanOrEqual(24);
  });
});
