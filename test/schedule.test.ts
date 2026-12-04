import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { claimRun } from "../src/db/job-runs";
import { runScheduled } from "../src/scheduler/dispatcher";
import { scheduledJobs } from "../src/scheduler/registry";
import { buildSchedules, dueJobs, type Schedule } from "../src/scheduler/schedule";
import { addDays, isoWeekKey, localDate, zonedParts, zonedTimeToUtc } from "../src/time";
import { makeDeps, testConfig } from "./helpers";

const daily: Schedule = { job: "checkin", kind: "daily", time: "10:00" };
const weekly: Schedule = { job: "weekly", kind: "weekly", weekday: 1, time: "10:00" };
const due = (iso: string, tz: string, schedules: Schedule[] = [daily, weekly]) => dueJobs(new Date(iso), tz, schedules);

describe("time zone helpers", () => {
  it("reads wall-clock time in a zone", () => {
    expect(zonedParts(new Date("2026-07-01T09:00:00Z"), "Europe/Lisbon")).toMatchObject({ date: "2026-07-01", time: "10:00", weekday: 3 });
    expect(zonedParts(new Date("2026-12-31T23:30:00Z"), "Asia/Tokyo")).toMatchObject({ date: "2027-01-01", time: "08:30" });
    expect(localDate(new Date("2026-12-04T02:00:00Z"), "America/Los_Angeles")).toBe("2026-12-03");
  });

  it("converts local times to UTC across daylight-saving changes", () => {
    expect(zonedTimeToUtc("2026-01-15", "10:00", "America/New_York").toISOString()).toBe("2026-01-15T15:00:00.000Z");
    expect(zonedTimeToUtc("2026-07-15", "10:00", "America/New_York").toISOString()).toBe("2026-07-15T14:00:00.000Z");
    expect(zonedTimeToUtc("2026-03-29", "10:00", "Europe/Lisbon").toISOString()).toBe("2026-03-29T09:00:00.000Z");
    expect(zonedTimeToUtc("2026-06-01", "10:00", "Asia/Kathmandu").toISOString()).toBe("2026-06-01T04:15:00.000Z");
  });

  it("does date arithmetic and ISO weeks", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(isoWeekKey("2026-12-04")).toBe("2026-W49");
    expect(isoWeekKey("2027-01-01")).toBe("2026-W53");
  });
});

describe("which jobs are due", () => {
  it("runs the daily job at local check-in time, not UTC", () => {
    // Lisbon is UTC+0 in winter and UTC+1 in summer.
    expect(due("2026-12-04T10:00:00Z", "Europe/Lisbon")).toEqual([{ job: "checkin", runKey: "2026-12-04" }]);
    expect(due("2026-07-03T09:00:00Z", "Europe/Lisbon")).toEqual([{ job: "checkin", runKey: "2026-07-03" }]);
    expect(due("2026-07-03T09:45:00Z", "Europe/Lisbon")).toEqual([{ job: "checkin", runKey: "2026-07-03" }]); // catch-up window
    expect(due("2026-07-03T10:00:00Z", "Europe/Lisbon")).toEqual([]); // an hour late: window closed
    expect(due("2026-07-03T08:45:00Z", "Europe/Lisbon")).toEqual([]);
    expect(due("2026-07-03T10:00:00Z", "UTC")).toEqual([{ job: "checkin", runKey: "2026-07-03" }]);
  });

  it("handles zones far from UTC and half-hour offsets", () => {
    // New York 10:00 EST = 15:00 UTC; Kolkata 10:00 = 04:30 UTC; Kathmandu 10:00 = 04:15 UTC.
    expect(due("2026-12-04T15:00:00Z", "America/New_York")).toEqual([{ job: "checkin", runKey: "2026-12-04" }]);
    expect(due("2026-12-04T04:30:00Z", "Asia/Kolkata")).toEqual([{ job: "checkin", runKey: "2026-12-04" }]);
    expect(due("2026-12-04T04:15:00Z", "Asia/Kathmandu")).toEqual([{ job: "checkin", runKey: "2026-12-04" }]);
    expect(due("2026-12-04T04:00:00Z", "Asia/Kathmandu")).toEqual([]);
  });

  it("uses the local date for the run key when UTC is on a different day", () => {
    // Auckland (UTC+13 in December): 10:00 local on Friday 4 Dec is 21:00 UTC on Thursday 3 Dec.
    expect(due("2026-12-03T21:00:00Z", "Pacific/Auckland")).toEqual([{ job: "checkin", runKey: "2026-12-04" }]);
  });

  it("runs the weekly job only on the configured weekday", () => {
    // 2026-12-07 is a Monday.
    expect(due("2026-12-07T10:15:00Z", "Europe/Lisbon")).toEqual([
      { job: "checkin", runKey: "2026-12-07" },
      { job: "weekly", runKey: "2026-12-07" },
    ]);
    expect(due("2026-12-08T10:15:00Z", "Europe/Lisbon")).toEqual([{ job: "checkin", runKey: "2026-12-08" }]);
    // Monday 10:00 in Los Angeles is Monday 18:00 UTC.
    expect(due("2026-12-07T18:00:00Z", "America/Los_Angeles").map((d) => d.job)).toEqual(["checkin", "weekly"]);
  });

  it("keeps the catch-up window across midnight", () => {
    const late: Schedule = { job: "late", kind: "daily", time: "23:30" };
    expect(due("2026-12-04T23:45:00Z", "UTC", [late])).toEqual([{ job: "late", runKey: "2026-12-04" }]);
    expect(due("2026-12-05T00:15:00Z", "UTC", [late])).toEqual([{ job: "late", runKey: "2026-12-04" }]);
    expect(due("2026-12-05T00:30:00Z", "UTC", [late])).toEqual([]);
  });

  it("copes with daylight-saving days", () => {
    // Clocks go forward in New York on 2026-03-08 (02:00 -> 03:00). 10:00 EDT = 14:00 UTC.
    expect(due("2026-03-08T14:00:00Z", "America/New_York")).toEqual([{ job: "checkin", runKey: "2026-03-08" }]);
    expect(due("2026-03-08T15:00:00Z", "America/New_York")).toEqual([]);
  });

  it("builds the schedule from the configuration", () => {
    const schedules = buildSchedules(testConfig({ CHECKIN_TIME: "09:30", WEEKLY_DAY: "Friday", WEEKLY_TIME: "16:00" }));
    expect(schedules).toEqual([
      { job: "checkin", kind: "daily", time: "09:30" },
      { job: "weekly", kind: "weekly", weekday: 5, time: "16:00" },
      { job: "tick", kind: "every_tick" },
    ]);
  });
});

describe("dispatcher", () => {
  it("claims each run once", async () => {
    const now = new Date("2026-12-04T10:00:00Z");
    expect(await claimRun(env.DB, "checkin", "2026-12-04", now)).toBe(true);
    expect(await claimRun(env.DB, "checkin", "2026-12-04", now)).toBe(false);
    expect(await claimRun(env.DB, "checkin", "2026-12-05", now)).toBe(true);
  });

  it("runs due jobs once per day, and every-tick jobs every time", async () => {
    const deps = makeDeps();
    const calls: string[] = [];
    const saved = { ...scheduledJobs };
    for (const key of Object.keys(scheduledJobs)) delete scheduledJobs[key];
    scheduledJobs.checkin = async (_d, ctx) => void calls.push(`checkin ${ctx.runKey}`);
    scheduledJobs.tick = async () => void calls.push("tick");
    try {
      await runScheduled(deps, new Date("2026-12-04T10:00:00Z"));
      await runScheduled(deps, new Date("2026-12-04T10:15:00Z"));
      expect(calls).toEqual(["checkin 2026-12-04", "tick", "tick"]);
    } finally {
      for (const key of Object.keys(scheduledJobs)) delete scheduledJobs[key];
      Object.assign(scheduledJobs, saved);
    }
  });
});
