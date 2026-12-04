/** Due-tomorrow reminder DMs, sent at check-in time. */
import type { Deps } from "./deps";
import { addDays } from "./time";
import { shortDate, rowToTask, type Task } from "./tasks/model";
import { truncate } from "./discord/limits";

export async function sendDueTomorrowReminders(deps: Deps, today: string): Promise<number> {
  const tomorrow = addDays(today, 1);
  const { results } = await deps.db
    .prepare("SELECT * FROM tasks WHERE due_date = ? AND status != 'done' AND assignee_id IS NOT NULL ORDER BY id")
    .bind(tomorrow)
    .all<Record<string, unknown>>();
  const byPerson = new Map<string, Task[]>();
  for (const row of results) {
    const t = rowToTask(row);
    byPerson.set(t.assigneeId!, [...(byPerson.get(t.assigneeId!) ?? []), t]);
  }
  let sent = 0;
  for (const [userId, tasks] of byPerson) {
    const lines = tasks.map((t) => `• #${t.id} ${truncate(t.title, 120)}`);
    const content = truncate(`⏰ Due tomorrow (${shortDate(tomorrow)}):\n${lines.join("\n")}`, 2000);
    try {
      await deps.discord.sendDm(userId, { content });
      sent++;
    } catch (err) {
      console.warn(`Could not DM ${userId} (DMs from server members may be turned off)`, err);
    }
  }
  return sent;
}
