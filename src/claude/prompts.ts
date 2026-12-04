/**
 * System prompts and the user turns built from database rows. Anything a person wrote (chat,
 * transcripts, task titles, names) goes inside dataBlock(), and every system prompt ends with
 * DATA_NOT_INSTRUCTIONS.
 */
import type { Member } from "../db/members";
import type { Task } from "../tasks/model";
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
