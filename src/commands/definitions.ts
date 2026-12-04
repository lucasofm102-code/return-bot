/**
 * Slash command definitions, registered on the server by scripts/register-commands.ts during
 * each Workers Build. No Worker-only imports here: the script runs in Node.
 */
import type {
  APIApplicationCommandBasicOption,
  APIApplicationCommandOption,
  APIApplicationCommandSubcommandOption,
  RESTPostAPIChatInputApplicationCommandsJSONBody,
  RESTPutAPIApplicationGuildCommandsJSONBody,
} from "discord-api-types/v10";
import { ApplicationCommandOptionType as O, InteractionContextType } from "../discord/constants";

export interface CommandConfig {
  expenseCategories: string[];
}

type Choice = { name: string; value: string };
const choices = (pairs: Array<[string, string]>): Choice[] => pairs.map(([name, value]) => ({ name, value }));

export const PRIORITY_CHOICES = choices([
  ["High", "high"],
  ["Medium", "medium"],
  ["Low", "low"],
]);
export const STATUS_CHOICES = choices([
  ["Not done (open, in progress, blocked)", "active"],
  ["Open", "open"],
  ["In progress", "in_progress"],
  ["Blocked", "blocked"],
  ["Done", "done"],
  ["All", "all"],
]);
const JOB_CHOICES = choices([
  ["checkin: morning post and due-tomorrow reminders", "checkin"],
  ["weekly: weekly report and priority vote", "weekly"],
  ["tick: close finished votes", "tick"],
]);
const CHART_CHOICES = choices([
  ["Open tasks by person", "open_by_person"],
  ["Open tasks by priority", "open_by_priority"],
  ["Opened vs closed (8 weeks)", "opened_closed"],
  ["Spending by category (this month)", "spending"],
]);

// --- Option builders ---------------------------------------------------------------

export const opt = {
  string: (name: string, description: string, extra: Partial<{ required: boolean; max_length: number; choices: Choice[] }> = {}) =>
    ({ type: O.String, name, description, ...extra }) as APIApplicationCommandBasicOption,
  integer: (name: string, description: string, required = false) =>
    ({ type: O.Integer, name, description, required, min_value: 1 }) as APIApplicationCommandBasicOption,
  number: (name: string, description: string, extra: Partial<{ required: boolean; min_value: number }> = {}) =>
    ({ type: O.Number, name, description, ...extra }) as APIApplicationCommandBasicOption,
  boolean: (name: string, description: string) => ({ type: O.Boolean, name, description }) as APIApplicationCommandBasicOption,
  user: (name: string, description: string, required = false) => ({ type: O.User, name, description, required }) as APIApplicationCommandBasicOption,
  attachment: (name: string, description: string, required = false) =>
    ({ type: O.Attachment, name, description, required }) as APIApplicationCommandBasicOption,
};

export function subcommand(name: string, description: string, options: APIApplicationCommandBasicOption[] = []): APIApplicationCommandSubcommandOption {
  // Discord requires required options to come first.
  const sorted = [...options].sort((a, b) => Number(Boolean(b.required)) - Number(Boolean(a.required)));
  return { type: O.Subcommand, name, description, options: sorted };
}

export function slash(name: string, description: string, options: APIApplicationCommandOption[] = []): RESTPostAPIChatInputApplicationCommandsJSONBody {
  const sorted = options.some((o) => o.type === O.Subcommand || o.type === O.SubcommandGroup)
    ? options
    : [...options].sort((a, b) => Number(Boolean((b as { required?: boolean }).required)) - Number(Boolean((a as { required?: boolean }).required)));
  return { name, description, options: sorted, contexts: [InteractionContextType.Guild] };
}

const taskId = (description = "Task number, e.g. 12") => opt.integer("id", description, true);

// --- Commands by feature --------------------------------------------------------

export function taskCommandDefinitions(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  return [
    slash("task", "Work with one task", [
      subcommand("add", "Add a task", [
        opt.string("title", "What needs doing", { required: true, max_length: 200 }),
        opt.string("description", "More detail", { max_length: 1500 }),
        opt.user("assignee", "Who does it"),
        opt.string("priority", "High, medium or low (default medium)", { choices: PRIORITY_CHOICES }),
        opt.string("due", "Due date: 2026-12-20, today, tomorrow, friday, in 3 days"),
        opt.string("group", "Group label, e.g. a client or project", { max_length: 50 }),
      ]),
      subcommand("edit", "Change a task's details", [
        taskId(),
        opt.string("title", "New title", { max_length: 200 }),
        opt.string("description", "New description (or 'none')", { max_length: 1500 }),
        opt.string("priority", "New priority", { choices: PRIORITY_CHOICES }),
        opt.string("due", "New due date (or 'none')"),
        opt.string("group", "New group label (or 'none')", { max_length: 50 }),
      ]),
      subcommand("assign", "Assign a task (to you if nobody is picked)", [taskId(), opt.user("user", "Who should do it")]),
      subcommand("start", "Mark a task as in progress", [taskId()]),
      subcommand("done", "Mark a task as done", [taskId()]),
      subcommand("block", "Mark a task as blocked", [
        taskId(),
        opt.string("by", "What blocks it: another task like #3, or a short reason", { required: true, max_length: 200 }),
      ]),
      subcommand("show", "Show a task and its recent changes", [taskId()]),
      subcommand("update", "Describe progress on a task in your own words; I update it", [
        taskId(),
        opt.string("text", "What happened, e.g. 'sent the draft, waiting on feedback until Friday'", { required: true, max_length: 4000 }),
      ]),
    ]),
    slash("tasks", "List tasks", [
      opt.boolean("mine", "Only my tasks"),
      opt.user("person", "Only this person's tasks"),
      opt.string("status", "Which statuses (default: not done)", { choices: STATUS_CHOICES }),
      opt.string("priority", "Only this priority", { choices: PRIORITY_CHOICES }),
    ]),
    slash("history", "Show every change to a task", [opt.integer("task", "Task number", true)]),
    slash("undo", "Undo one change from the change log", [opt.integer("event", "The change number (the E number)", true)]),
    slash("setup", "Find or create the bot's channels and post the task board"),
    slash("admin", "Admin tools", [
      subcommand("import", "Import tasks from a pasted list"),
      subcommand("run", "Run a scheduled job now", [opt.string("job", "Which job", { required: true, choices: JOB_CHOICES })]),
      subcommand("export", "Download every table as CSV files"),
    ]),
    slash("graph", "Show a chart", [opt.string("chart", "Which chart", { required: true, choices: CHART_CHOICES })]),
  ];
}

export function checkinCommandDefinitions(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  return [
    slash("checkin", "Check in: what you did, what's next, what's blocking (opens a form)", [
      opt.string("text", "Your update, if you'd rather type it here than in the form", { max_length: 4000 }),
    ]),
  ];
}

const MONTH_HELP = "Month: 2026-12, this, last or all (default: this month)";

export function moneyCommandDefinitions(config: CommandConfig): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  const categories = choices(config.expenseCategories.slice(0, 25).map((c) => [c, c]));
  return [
    slash("expense", "Shared expenses", [
      subcommand("add", "Log an expense", [
        opt.number("amount", "How much, e.g. 12.50", { required: true, min_value: 0.01 }),
        opt.string("category", "Category", { required: true, choices: categories }),
        opt.string("note", "What it was for", { required: true, max_length: 300 }),
        opt.user("paid_by", "Who paid (default: you)"),
        opt.string("currency", "Three-letter currency code (default: the team currency)", { max_length: 3 }),
        opt.string("date", "When: 2026-12-03, today or yesterday (default: today)"),
      ]),
      subcommand("list", "List expenses for a month", [opt.string("month", MONTH_HELP)]),
      subcommand("delete", "Delete an expense (can be undone)", [opt.integer("id", "Expense number", true)]),
      subcommand("summary", "Totals by category and payer, and who owes whom", [opt.string("month", MONTH_HELP)]),
    ]),
    slash("decide", "Record a decision (posted in #decisions)", [
      opt.string("text", "The decision", { required: true, max_length: 1000 }),
      opt.integer("task", "Related task number"),
    ]),
    slash("decisions", "List or search decisions", [
      opt.string("search", "Words to look for", { max_length: 100 }),
      opt.integer("last", "How many to show (default 10, at most 25)"),
      opt.boolean("include_revoked", "Include revoked decisions"),
    ]),
    slash("decision", "Change a decision", [
      subcommand("revoke", "Revoke a decision (it stays on record, marked revoked)", [
        opt.integer("id", "Decision number", true),
        opt.string("reason", "Why it's revoked", { required: true, max_length: 500 }),
      ]),
    ]),
  ];
}

export function notesCommandDefinitions(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  return [
    slash("notes", "Call notes", [
      subcommand("upload", "Turn a call transcript into notes (.txt, .md, .vtt or .srt)", [
        opt.attachment("file", "The transcript file, e.g. from NotesBot or DiscMeet", true),
      ]),
      subcommand("rolling", "Download the notes of recent calls as one Markdown file", [
        opt.integer("weeks", "How many weeks back (default 4, at most 12)"),
      ]),
    ]),
  ];
}

export function commandDefinitions(config: CommandConfig): RESTPutAPIApplicationGuildCommandsJSONBody {
  return [...taskCommandDefinitions(), ...checkinCommandDefinitions(), ...moneyCommandDefinitions(config), ...notesCommandDefinitions()];
}
