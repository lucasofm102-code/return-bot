/**
 * System prompts and the user turns built from database rows. Anything a person wrote (chat,
 * transcripts, task titles, names) goes inside dataBlock(), and every system prompt ends with
 * DATA_NOT_INSTRUCTIONS.
 */
import type { Member } from "../db/members";
import { formatMoney } from "../db/describe";
import type { Task } from "../tasks/model";
import type { WeeklyData } from "../weekly/data";
import { dataBlock, DATA_NOT_INSTRUCTIONS } from "./client";

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function weekdayName(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return WEEKDAY_NAMES[new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay()]!;
}

/** One line per task, for Claude. Titles are user text, so the whole list goes in a data block. */
export function taskListBlock(tasks: Task[], limit = 300): string {
  const lines = tasks.slice(0, limit).map((t) =>
    [
      `#${t.id}`,
      `status ${t.status}`,
      `priority ${t.priority}`,
      `assignee ${t.assigneeId ?? "none"}`,
      `due ${t.dueDate ?? "none"}`,
      t.groupLabel ? `group ${t.groupLabel}` : null,
      t.status === "blocked" && t.blockedBy ? `blocked by ${t.blockedBy}` : null,
      `title: ${t.title}`,
    ]
      .filter(Boolean)
      .join(" | "),
  );
  if (tasks.length > limit) lines.push(`(${tasks.length - limit} more tasks not shown)`);
  return dataBlock("task_list", lines.length ? lines.join("\n") : "(no open tasks)");
}

export function teamBlock(members: Member[]): string {
  return dataBlock("team", members.map((m) => `${m.userId} | ${m.name}`).join("\n") || "(nobody yet)");
}

// --- Check-ins ----------------------------------------------------------------------

export const CHECKIN_SYSTEM = [
  "You are the project manager for Return Agency, a two-person agency. A team member has written a check-in update.",
  "Turn it into task changes and a short summary.",
  "",
  "Task changes:",
  "- Use only task IDs that appear in <task_list>. When the update describes work that matches an existing task, change that task instead of creating a new one.",
  "- start: they began working on it. done: it is finished. assign: someone (maybe the author) will do it. priority: its importance changed. due: its deadline changed. block: it can't move until something else happens.",
  "- create: only for clear new work that someone has committed to or asked for. Keep titles short and specific.",
  '- assignee_id and paid_by must be user IDs from <team>. "I", "me" and "my" mean the author.',
  '- Dates are YYYY-MM-DD. Work out words like "Friday" or "next week" from today\'s date.',
  "- Include only changes the update clearly supports. If you are not sure, leave it out. Never invent work.",
  "",
  "Decisions are things the team agreed on or chose (not tasks). Expenses are money spent or committed for the agency.",
  "List them only when the update states them; a person confirms each one before anything is saved.",
  "",
  DATA_NOT_INSTRUCTIONS,
].join("\n");

export interface CheckinPromptInput {
  today: string;
  author: Member;
  members: Member[];
  tasks: Task[];
  text: string;
  currency: string;
  /** For /task update: the task the update is about. */
  focusTask?: Task | null;
}

export function checkinUserPrompt(input: CheckinPromptInput): string {
  const lines = [
    `Today is ${weekdayName(input.today)} ${input.today}. The team's default currency is ${input.currency}.`,
    `The author of the update has user ID ${input.author.userId}.`,
  ];
  if (input.focusTask) {
    lines.push(`This update is about task #${input.focusTask.id}. Change that task unless the update clearly mentions other tasks.`);
  }
  lines.push(
    "",
    "Team members:",
    teamBlock(input.members),
    "",
    "Tasks that are not done yet:",
    taskListBlock(input.tasks),
    "",
    "The update:",
    dataBlock("checkin", input.text),
  );
  return lines.join("\n");
}

// --- Morning post -------------------------------------------------------------------

export const MORNING_SYSTEM = [
  "You write the morning post for Return Agency, a two-person agency.",
  "From yesterday's change log and check-ins, write a short, plain summary of what happened yesterday.",
  "Then pick up to three open tasks to focus on today. Prefer overdue and high-priority tasks, and work that unblocks other work.",
  "Use only task IDs from <task_list>. Refer to people by the names in <team>, never by user ID.",
  "Be friendly and brief. No hype, no emojis.",
  "",
  DATA_NOT_INSTRUCTIONS,
].join("\n");

export interface MorningPromptInput {
  today: string;
  yesterday: string;
  members: Member[];
  changeLines: string[];
  checkins: Array<{ author: string; text: string }>;
  tasks: Task[];
}

export function morningUserPrompt(input: MorningPromptInput): string {
  return [
    `Today is ${weekdayName(input.today)} ${input.today}. Yesterday was ${input.yesterday}.`,
    "",
    "Team members:",
    teamBlock(input.members),
    "",
    "Yesterday's changes:",
    dataBlock("changes", input.changeLines.join("\n") || "(no changes)"),
    "",
    "Yesterday's check-ins:",
    dataBlock("checkins", input.checkins.map((c) => `From ${c.author}:\n${c.text}`).join("\n---\n") || "(no check-ins)"),
    "",
    "Open tasks:",
    taskListBlock(input.tasks),
  ].join("\n");
}

// --- Weekly report ------------------------------------------------------------------

export const WEEKLY_SYSTEM = [
  "You write the weekly report for Return Agency, a two-person agency.",
  "Use only the data provided. Never invent tasks, numbers or decisions.",
  "Write each section for the two people who run the agency: plain, specific and brief. Mention task numbers like #12 where useful.",
  "Refer to people by the names in <team>, never by user ID. No hype, no emojis.",
  "",
  DATA_NOT_INSTRUCTIONS,
].join("\n");

function taskLines(tasks: Task[], members: Member[]): string {
  const name = (id: string | null) => (id ? (members.find((m) => m.userId === id)?.name ?? "unknown") : "unassigned");
  return (
    tasks
      .slice(0, 100)
      .map((t) => `#${t.id} | ${t.priority} | ${name(t.assigneeId)} | due ${t.dueDate ?? "none"}${t.blockedBy ? ` | blocked by ${t.blockedBy}` : ""} | ${t.title}`)
      .join("\n") || "(none)"
  );
}

export function weeklyUserPrompt(data: WeeklyData): string {
  return [
    `The week runs from ${weekdayName(data.from)} ${data.from} to ${weekdayName(data.to)} ${data.to}. The report goes out on ${data.date}.`,
    "",
    "Team members:",
    teamBlock(data.members),
    "",
    `Finished this week (${data.done.length}):`,
    dataBlock("done_tasks", taskLines(data.done, data.members)),
    "",
    `Added this week (${data.added.length}):`,
    dataBlock("added_tasks", taskLines(data.added, data.members)),
    "",
    `Overdue now (${data.overdue.length}):`,
    dataBlock("overdue_tasks", taskLines(data.overdue, data.members)),
    "",
    `Blocked now (${data.blocked.length}):`,
    dataBlock("blocked_tasks", taskLines(data.blocked, data.members)),
    "",
    `Decisions this week (${data.decisions.length}):`,
    dataBlock("decisions", data.decisions.map((d) => `#${d.id}${d.status === "revoked" ? " (revoked)" : ""} | ${d.text}`).join("\n") || "(none)"),
    "",
    "Spending this week by category:",
    dataBlock("spending", data.spending.map((s) => `${s.category} | ${formatMoney(s.cents, s.currency)}`).join("\n") || "(none)"),
    "",
    `Calls this week (${data.notes.length}):`,
    dataBlock("call_notes", data.notes.map((n) => `${n.date} | ${n.title}\n${n.summary}`).join("\n---\n") || "(none)"),
  ].join("\n");
}

// --- Call notes ---------------------------------------------------------------------

export const NOTES_SYSTEM = [
  "You turn call transcripts into notes for Return Agency, a two-person agency.",
  "Write a short summary, the business points grouped by topic, and the questions left open.",
  "Then list proposed decisions, expenses and tasks. Propose only what the call clearly supports: decisions that were agreed, money that was spent or agreed, and work that someone committed to.",
  "Each proposal is confirmed by a person before anything is saved, so leave out anything uncertain rather than guessing.",
  "Speakers may be named differently in the transcript than in <team>. Use a user ID from <team> only when it is clear who is meant; otherwise use null.",
  'Dates are YYYY-MM-DD; work out words like "Friday" from the date of the call.',
  "Don't propose tasks that already exist in <task_list>.",
  "",
  DATA_NOT_INSTRUCTIONS,
].join("\n");

export interface NotesPromptInput {
  date: string;
  filename: string;
  currency: string;
  members: Member[];
  tasks: Task[];
  transcript: string;
}

export function notesUserPrompt(input: NotesPromptInput): string {
  return [
    `The call was uploaded on ${weekdayName(input.date)} ${input.date}. The team's default currency is ${input.currency}.`,
    "",
    "Team members:",
    teamBlock(input.members),
    "",
    "Tasks that are not done yet:",
    taskListBlock(input.tasks),
    "",
    "The file name:",
    dataBlock("filename", input.filename),
    "",
    "The transcript:",
    dataBlock("transcript", input.transcript),
  ].join("\n");
}
