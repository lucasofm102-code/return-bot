/**
 * QuickChart image links for Discord embeds. Charts carry only counts and short labels
 * (people, priorities, weeks, categories) - never task titles - and use the agency colours.
 */
import { COLORS } from "./discord/responses";

const QUICKCHART = "https://quickchart.io/chart";
const GRID = "rgba(243, 237, 230, 0.15)"; // the text colour, faded

export interface ChartPoint {
  label: string;
  value: number;
}

interface ChartJsConfig {
  type: "bar" | "line";
  data: {
    labels: string[];
    datasets: Array<Record<string, unknown> & { label: string; data: number[] }>;
  };
  options: Record<string, unknown>;
}

function baseOptions(title: string, opts: { horizontal?: boolean; legend?: boolean } = {}): Record<string, unknown> {
  const axis = { ticks: { color: COLORS.text, precision: 0 }, grid: { color: GRID } };
  return {
    indexAxis: opts.horizontal ? "y" : "x",
    plugins: {
      title: { display: true, text: title, color: COLORS.text, font: { size: 18 } },
      legend: { display: opts.legend ?? false, labels: { color: COLORS.text } },
    },
    scales: { x: { ...axis, beginAtZero: true }, y: { ...axis, beginAtZero: true } },
  };
}

/** Builds the QuickChart URL for a Chart.js v4 config. */
export function chartUrl(config: ChartJsConfig, width = 640, height = 360): string {
  const params = new URLSearchParams({
    v: "4",
    w: String(width),
    h: String(height),
    bkg: COLORS.background,
    c: JSON.stringify(config),
  });
  return `${QUICKCHART}?${params.toString()}`;
}

/** Reads the chart config back out of a QuickChart URL (used by tests and for debugging). */
export function decodeChartUrl(url: string): ChartJsConfig {
  const c = new URL(url).searchParams.get("c");
  if (!c) throw new Error("Not a QuickChart URL");
  return JSON.parse(c) as ChartJsConfig;
}

function cleanLabel(label: string): string {
  const trimmed = label.trim() || "?";
  return trimmed.length > 24 ? `${trimmed.slice(0, 23)}…` : trimmed;
}

export function barChart(title: string, points: ChartPoint[], seriesLabel: string, horizontal = false): string {
  const data = points.length ? points : [{ label: "none yet", value: 0 }];
  return chartUrl({
    type: "bar",
    data: {
      labels: data.map((p) => cleanLabel(p.label)),
      datasets: [{ label: seriesLabel, data: data.map((p) => p.value), backgroundColor: COLORS.accent, borderColor: COLORS.accent }],
    },
    options: baseOptions(title, { horizontal }),
  });
}

export function openByPersonChart(points: ChartPoint[]): string {
  return barChart("Open tasks by person", points, "Open tasks");
}

export function openByPriorityChart(counts: { high: number; medium: number; low: number }): string {
  return barChart(
    "Open tasks by priority",
    [
      { label: "High", value: counts.high },
      { label: "Medium", value: counts.medium },
      { label: "Low", value: counts.low },
    ],
    "Open tasks",
  );
}

export interface WeekPoint {
  label: string;
  opened: number;
  closed: number;
}

export function openedVsClosedChart(weeks: WeekPoint[]): string {
  return chartUrl({
    type: "line",
    data: {
      labels: weeks.map((w) => cleanLabel(w.label)),
      datasets: [
        {
          label: "Opened",
          data: weeks.map((w) => w.opened),
          borderColor: COLORS.accent,
          backgroundColor: COLORS.accent,
          fill: false,
          tension: 0.25,
        },
        {
          label: "Closed",
          data: weeks.map((w) => w.closed),
          borderColor: COLORS.text,
          backgroundColor: COLORS.text,
          fill: false,
          tension: 0.25,
        },
      ],
    },
    options: baseOptions(`Tasks opened vs closed (last ${weeks.length} weeks)`, { legend: true }),
  });
}

export function spendingByCategoryChart(points: ChartPoint[], currency: string, period: string): string {
  return barChart(
    `Spending by category (${currency}, ${period})`,
    points.map((p) => ({ label: p.label, value: Math.round(p.value * 100) / 100 })),
    currency,
    true,
  );
}
