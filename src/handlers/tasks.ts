/** /task …, /tasks, /history, /undo and the Undo button. */
import type { APIEmbed, APIInteractionResponse } from "discord-api-types/v10";
import { afterChange } from "../after-change";
import type { Deps } from "../deps";
import { getEvent, listEntityEvents, newBatchId, undoEvent, type ChangeMeta, type EventRecord } from "../db/changelog";
import { describeEvent, sourceLabel } from "../db/describe";
import { upsertMember } from "../db/members";
import { ButtonStyle } from "../discord/constants";
import { customId } from "../discord/custom-id";
import { fitLines, LIMITS, truncate } from "../discord/limits";
import { ACCENT_INT, button, buttonRows, ephemeral } from "../discord/responses";
import { localDate } from "../time";
import {
  addTask,
  changeTask,
  getTask,
  listTasks,
  parseDueDate,
  PRIORITY_LABEL,
  STATUS_LABEL,
  shortDate,
  taskLine,
  type Priority,
  type Status,
  type Task,
  type TaskPatch,
} from "../tasks/model";
import { isPriority } from "../tasks/import";
import type { CommandHandler, CommandOptions, ComponentHandler, HandlerContext } from "./context";

export function changeMeta(deps: Deps, actor: string, prefix = "cmd"): ChangeMeta {
  return { actor, source: "command", batchId: newBatchId(prefix), at: deps.now().toISOString() };
}

function today(deps: Deps): string {
  return localDate(deps.now(), deps.config.timezone);
}

/** Reads a user option and checks the person has the team role. undefined = option not given. */
export async function teamUserOption(
  ctx: HandlerContext,
  options: CommandOptions,
  name: string,
): Promise<{ ok: true; id: string | undefined } | { ok: false; message: string }> {
  const id = options.user(name);
  if (!id) return { ok: true, id: undefined };
  if (id === ctx.user.id) return { ok: true, id };
  const roles = options.userRoles(name);
  if (!roles || !roles.includes(ctx.deps.config.teamRoleId)) {
    return { ok: false, message: `<@${id}> isn't on the team (they need the Team role).` };
  }
  await upsertMember(ctx.deps.db, { userId: id, name: options.userName(name) ?? "Team member" }, ctx.deps.now());
  return { ok: true, id };
}

/** The reply after a change: what changed, with an Undo button per event. */
export function changeReply(lines: string[], eventIds: number[], extra?: string): APIInteractionResponse {
  const content = [...lines, ...(extra ? [extra] : [])].join("\n");
  const buttons = eventIds.slice(0, 25).map((id) => button(customId("undo", id), `Undo E${id}`, ButtonStyle.Secondary));
  return ephemeral(truncate(content, LIMITS.content), { components: buttonRows(buttons) });
}

async function loadTask(ctx: HandlerContext, options: CommandOptions): Promise<Task | APIInteractionResponse> {
  const id = options.integer("id");
  if (id === undefined) return ephemeral("Please give a task ID.");
  const task = await getTask(ctx.deps.db, id);
  return task ?? ephemeral(`There's no task #${id}.`);
}

/** Applies a patch to one task and replies; shared by start/done/assign/edit/block. */
async function applyPatch(
  ctx: HandlerContext,
  task: Task,
  patch: TaskPatch,
  noChange: string,
  after?: (updated: Task) => Promise<void>,
): Promise<APIInteractionResponse> {
  const meta = changeMeta(ctx.deps, ctx.user.id);
  const result = await changeTask(ctx.deps.db, task, patch, meta);
  if (result.kind === "not_found") return ephemeral(`Task #${task.id} no longer exists.`);
  if (result.kind === "unchanged") return ephemeral(noChange);
  ctx.waitUntil(afterChange(ctx.deps, meta.batchId));
  const event = await getEvent(ctx.deps.db, result.eventId);
  if (after) {
    const updated = await getTask(ctx.deps.db, task.id);
    if (updated) ctx.waitUntil(after(updated).catch((err) => console.warn("Follow-up after change failed", err)));
  }
  return changeReply(event ? [describeEvent(event)] : [`Updated task #${task.id}.`], event ? [event.id] : []);
}

const taskAdd: CommandHandler = async (ctx, options) => {
  const title = options.string("title")?.trim();
  if (!title) return ephemeral("Please give the task a title.");
  const assignee = await teamUserOption(ctx, options, "assignee");
  if (!assignee.ok) return ephemeral(assignee.message);
  let dueDate: string | null = null;
  const dueText = options.string("due");
  if (dueText) {
    const parsed = parseDueDate(dueText, today(ctx.deps));
    if (!parsed.ok) return ephemeral(parsed.error);
    dueDate = parsed.value;
  }
  const priority = options.string("priority");
  const meta = changeMeta(ctx.deps, ctx.user.id);
  const { task, eventId } = await addTask(
    ctx.deps.db,
    {
      title,
      description: options.string("description") ?? null,
      assigneeId: assignee.id ?? null,
      priority: isPriority(priority) ? priority : "medium",
      dueDate,
      groupLabel: options.string("group") ?? null,
    },
    meta,
  );
  ctx.waitUntil(afterChange(ctx.deps, meta.batchId));
  if (task.assigneeId && task.assigneeId !== ctx.user.id) ctx.waitUntil(notifyAssigned(ctx.deps, task, ctx.user.id));
  return changeReply([`Created ${taskLine(task, today(ctx.deps))}`], [eventId]);
};

const taskEdit: CommandHandler = async (ctx, options) => {
  const task = await loadTask(ctx, options);
  if (!("id" in task)) return task;
  const patch: TaskPatch = {};
  const title = options.string("title");
  if (title !== undefined) {
    if (!title.trim()) return ephemeral("The title can't be empty.");
    patch.title = title;
  }
  const description = options.string("description");
  if (description !== undefined) patch.description = ["none", "clear"].includes(description.trim().toLowerCase()) ? null : description;
  const priority = options.string("priority");
  if (isPriority(priority)) patch.priority = priority;
  const due = options.string("due");
  if (due !== undefined) {
    const parsed = parseDueDate(due, today(ctx.deps));
    if (!parsed.ok) return ephemeral(parsed.error);
    patch.dueDate = parsed.value;
  }
  const group = options.string("group");
  if (group !== undefined) patch.groupLabel = ["none", "clear"].includes(group.trim().toLowerCase()) ? null : group;
  if (Object.keys(patch).length === 0) return ephemeral("Tell me what to change: title, description, priority, due or group.");
  return applyPatch(ctx, task, patch, `Task #${task.id} already looks like that.`);
};

async function notifyAssigned(deps: Deps, task: Task, by: string): Promise<void> {
  if (!task.assigneeId) return;
  await deps.discord
    .sendDm(task.assigneeId, { content: `📌 <@${by}> assigned you ${taskLine(task, localDate(deps.now(), deps.config.timezone))}` })
    .catch((err) => console.warn("Could not send the assignment DM", err));
}

const taskAssign: CommandHandler = async (ctx, options) => {
  const task = await loadTask(ctx, options);
  if (!("id" in task)) return task;
  const user = await teamUserOption(ctx, options, "user");
  if (!user.ok) return ephemeral(user.message);
  const assigneeId = user.id ?? ctx.user.id;
  return applyPatch(ctx, task, { assigneeId }, `Task #${task.id} is already assigned to <@${assigneeId}>.`, async (updated) => {
    if (assigneeId !== ctx.user.id) await notifyAssigned(ctx.deps, updated, ctx.user.id);
  });
};

const taskStart: CommandHandler = async (ctx, options) => {
  const task = await loadTask(ctx, options);
  if (!("id" in task)) return task;
  const patch: TaskPatch = { status: "in_progress" };
  if (!task.assigneeId) patch.assigneeId = ctx.user.id;
  return applyPatch(ctx, task, patch, `Task #${task.id} is already in progress.`);
};

const taskDone: CommandHandler = async (ctx, options) => {
  const task = await loadTask(ctx, options);
  if (!("id" in task)) return task;
  return applyPatch(ctx, task, { status: "done" }, `Task #${task.id} is already done.`);
};

/** "#3" or "3" must be an existing task; anything else is a free-text reason. */
export async function normaliseBlockedBy(db: D1Database, text: string, selfId: number): Promise<{ ok: true; value: string } | { ok: false; message: string }> {
  const trimmed = text.trim();
  const ref = /^#?(\d+)$/.exec(trimmed);
  if (!ref) return trimmed ? { ok: true, value: truncate(trimmed, 200) } : { ok: false, message: "Say what the task is blocked by." };
  const id = Number(ref[1]);
  if (id === selfId) return { ok: false, message: "A task can't block itself." };
  if (!(await getTask(db, id))) return { ok: false, message: `There's no task #${id}.` };
  return { ok: true, value: `#${id}` };
}

const taskBlock: CommandHandler = async (ctx, options) => {
  const task = await loadTask(ctx, options);
  if (!("id" in task)) return task;
  const by = await normaliseBlockedBy(ctx.deps.db, options.string("by") ?? "", task.id);
  if (!by.ok) return ephemeral(by.message);
  return applyPatch(ctx, task, { status: "blocked", blockedBy: by.value }, `Task #${task.id} is already blocked by ${by.value}.`);
};

export function taskEmbed(task: Task, history: EventRecord[], todayDate: string): APIEmbed {
  const fields = [
    { name: "Status", value: STATUS_LABEL[task.status], inline: true },
    { name: "Priority", value: PRIORITY_LABEL[task.priority], inline: true },
    { name: "Assignee", value: task.assigneeId ? `<@${task.assigneeId}>` : "Unassigned", inline: true },
    { name: "Due", value: task.dueDate ? `${shortDate(task.dueDate)}${task.status !== "done" && task.dueDate < todayDate ? " (overdue)" : ""}` : "None", inline: true },
    { name: "Group", value: task.groupLabel ?? "None", inline: true },
  ];
  if (task.status === "blocked") fields.push({ name: "Blocked by", value: task.blockedBy ?? "Not specified", inline: true });
  if (history.length) {
    fields.push({
      name: "Recent changes",
      value: fitLines(history.slice(-5).map((e) => describeEvent(e)), LIMITS.embedFieldValue, (n) => `…${n} more (see /history)`),
      inline: false,
    });
  }
  return {
    title: truncate(`#${task.id} ${task.title}`, LIMITS.embedTitle),
    description: task.description ? truncate(task.description, 2000) : undefined,
    color: ACCENT_INT,
    fields,
    footer: { text: `Created by ${task.createdBy === "system" ? "the bot" : "a team member"} · ${task.createdAt.slice(0, 10)}` },
  };
}

const taskShow: CommandHandler = async (ctx, options) => {
  const task = await loadTask(ctx, options);
  if (!("id" in task)) return task;
  const history = await listEntityEvents(ctx.deps.db, "task", task.id, 20);
  return ephemeral("", { embeds: [taskEmbed(task, history, today(ctx.deps))] });
};

const tasksList: CommandHandler = async (ctx, options) => {
  const person = await teamUserOption(ctx, options, "person");
  if (!person.ok) return ephemeral(person.message);
  const assigneeId = options.boolean("mine") ? ctx.user.id : person.id;
  const status = (options.string("status") ?? "active") as Status | "active" | "all";
  const priority = options.string("priority") as Priority | undefined;
  const tasks = await listTasks(ctx.deps.db, { status, assigneeId, priority: isPriority(priority) ? priority : undefined });

  const filters = [
    assigneeId ? `for <@${assigneeId}>` : null,
    status === "active" ? "not done" : status === "all" ? "all statuses" : STATUS_LABEL[status as Status]?.toLowerCase(),
    priority && isPriority(priority) ? `${priority} priority` : null,
  ].filter(Boolean);
  const todayDate = today(ctx.deps);
  const description = tasks.length
    ? fitLines(tasks.map((t) => taskLine(t, todayDate)), 4000, (n) => `…and ${n} more. Narrow the filters to see them.`)
    : "No tasks match.";
  return ephemeral("", {
    embeds: [{ title: `Tasks (${tasks.length}) · ${filters.join(" · ")}`, description, color: ACCENT_INT }],
  });
};

const history: CommandHandler = async (ctx, options) => {
  const id = options.integer("task");
  if (id === undefined) return ephemeral("Please give a task ID.");
  const events = await listEntityEvents(ctx.deps.db, "task", id, 100);
  if (events.length === 0) return ephemeral(`No history for task #${id}.`);
  const lines = events.map((e) => {
    const when = `<t:${Math.floor(new Date(e.at).getTime() / 1000)}:f>`;
    const who = e.actor === "system" ? "the bot" : `<@${e.actor}>`;
    return `${describeEvent(e)} · ${sourceLabel(e.source)} by ${who} · ${when}${e.undoneBy ? ` · undone by E${e.undoneBy}` : ""}`;
  });
  // Newest last; if it doesn't fit, show the most recent ones.
  const reversed = fitLines([...lines].reverse(), LIMITS.content - 60, (n) => `…${n} older change(s) not shown`).split("\n").reverse();
  return ephemeral(`**History of task #${id}**\n${reversed.join("\n")}`);
};

/** Shared by /undo and the Undo button. */
export async function performUndo(ctx: HandlerContext, eventId: number): Promise<APIInteractionResponse> {
  const batchId = newBatchId("undo");
  const result = await undoEvent(ctx.deps.db, eventId, { actor: ctx.user.id, batchId, at: ctx.deps.now().toISOString() });
  switch (result.kind) {
    case "not_found":
      return ephemeral(`There's no change E${eventId}.`);
    case "already_undone":
      return ephemeral(`E${eventId} was already undone by E${result.undoneBy}.`);
    case "conflict":
      return ephemeral(
        `I can't undo E${eventId}: that ${result.original.entity} changed again afterwards` +
          (result.latestEventId ? ` (E${result.latestEventId}). Undo the newer change first.` : "."),
      );
    case "undone":
      ctx.waitUntil(afterChange(ctx.deps, batchId));
      return changeReply([`↩️ ${describeEvent(result.undoEvent)}`], [result.undoEvent.id]);
  }
}

const undoCommand: CommandHandler = async (ctx, options) => {
  const id = options.integer("event");
  if (id === undefined) return ephemeral("Please give the change number (the E number).");
  return performUndo(ctx, id);
};

const undoButton: ComponentHandler = async (ctx, args) => {
  const id = Number(args[0]);
  if (!Number.isInteger(id)) return ephemeral("That button is broken.");
  return performUndo(ctx, id);
};

export const taskCommands: Record<string, CommandHandler> = {
  "task add": taskAdd,
  "task edit": taskEdit,
  "task assign": taskAssign,
  "task start": taskStart,
  "task done": taskDone,
  "task block": taskBlock,
  "task show": taskShow,
  tasks: tasksList,
  history,
  undo: undoCommand,
};

export const taskComponents: Record<string, ComponentHandler> = {
  undo: undoButton,
};
