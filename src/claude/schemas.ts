/**
 * The structured replies Claude must give, as zod schemas. They are sent to the API as JSON
 * schemas (structured outputs) and every reply is validated against them again before use.
 * Numbers that must be whole (task IDs) are checked afterwards, against the database.
 */
import { z } from "zod";
import { PRIORITIES } from "../tasks/model";

export const TASK_ACTIONS = ["create", "start", "done", "assign", "priority", "due", "block"] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

const taskId = (description: string) => z.number().nullable().describe(description);

export const taskChangeSchema = z.object({
  action: z.enum(TASK_ACTIONS),
  task_id: taskId("ID of an existing task from <task_list>. null only when action is create."),
  title: z.string().nullable().describe("create only: a short, specific title for the new task"),
  assignee_id: z.string().nullable().describe("create or assign: the user ID of a team member from <team>"),
  priority: z.enum(PRIORITIES).nullable().describe("create or priority: the priority"),
  due_date: z.string().nullable().describe("create or due: YYYY-MM-DD. For action due, null removes the due date."),
  blocked_by: z.string().nullable().describe("block only: '#<id>' of the blocking task, or a short reason"),
  quote: z.string().describe("The words in the update this change is based on"),
});
export type TaskChange = z.infer<typeof taskChangeSchema>;

export const decisionSchema = z.object({
  text: z.string().describe("The decision, as one clear sentence"),
  task_id: taskId("Task from <task_list> the decision is about, or null"),
});

export function expenseSchema(categories: readonly string[]) {
  return z.object({
    amount: z.number().describe("Amount in major units, e.g. 12.5 for twelve euros fifty"),
    currency: z.string().nullable().describe("ISO 4217 code such as EUR or USD; null means the team's default currency"),
    category: z.enum(categories as [string, ...string[]]),
    paid_by: z.string().nullable().describe("User ID from <team> of whoever paid; null means the author"),
    note: z.string().describe("What it was for, in a few words"),
    spent_on: z.string().nullable().describe("YYYY-MM-DD; null means today"),
  });
}

/** A check-in or /task update. Built per call because the expense categories come from settings. */
export function checkinSchema(categories: readonly string[]) {
  return z.object({
    task_changes: z.array(taskChangeSchema),
    in_progress: z.array(z.string()).describe("What the author is working on now, as short phrases"),
    next: z.array(z.string()).describe("What the author plans to do next, as short phrases"),
    blockers: z.array(z.string()).describe("What is blocking the author, as short phrases"),
    decisions: z.array(decisionSchema),
    expenses: z.array(expenseSchema(categories)),
  });
}
export type CheckinAnalysis = z.infer<ReturnType<typeof checkinSchema>>;
export type ProposedDecision = z.infer<typeof decisionSchema>;
export type ProposedExpense = z.infer<ReturnType<typeof expenseSchema>>;

export const morningSchema = z.object({
  yesterday: z.string().describe("Two or three plain sentences on what happened yesterday"),
  top_priorities: z
    .array(
      z.object({
        task_id: z.number().describe("ID of an open task from <task_list>"),
        why: z.string().describe("Why it matters today, in under 15 words"),
      }),
    )
    .describe("Up to three open tasks to focus on today, most important first"),
});
export type MorningAnalysis = z.infer<typeof morningSchema>;

const section = (what: string) =>
  z.string().describe(`${what}. Under 500 characters. Short lines starting with "• " are fine. Say so briefly if there is nothing.`);

export const weeklySchema = z.object({
  summary: z.string().describe("Two or three plain sentences on the week as a whole"),
  done: section("What got finished"),
  added: section("What new work came in"),
  overdue: section("What is overdue and needs attention"),
  blockers: section("What is blocked, and on what"),
  decisions: section("Decisions made this week"),
  spending: section("Spending this week"),
});
export type WeeklyAnalysis = z.infer<typeof weeklySchema>;
