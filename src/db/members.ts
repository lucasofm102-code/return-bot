/**
 * Team members. The bot uses HTTP interactions only (no Gateway), so it learns who is on
 * the team from the interactions themselves: anyone who passes the team-role check is
 * recorded here. Assignees, payers and voters must be in this table.
 */

export interface Member {
  userId: string;
  name: string;
}

export async function upsertMember(db: D1Database, member: Member, now = new Date()): Promise<void> {
  const at = now.toISOString();
  await db
    .prepare(
      `INSERT INTO members (user_id, name, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, last_seen_at = excluded.last_seen_at`,
    )
    .bind(member.userId, member.name, at, at)
    .run();
}

/** Team members in the order they first used the bot. */
export async function listMembers(db: D1Database): Promise<Member[]> {
  const { results } = await db
    .prepare("SELECT user_id, name FROM members ORDER BY first_seen_at, user_id")
    .all<{ user_id: string; name: string }>();
  return results.map((r) => ({ userId: r.user_id, name: r.name }));
}

export async function isTeamMember(db: D1Database, userId: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 AS ok FROM members WHERE user_id = ?").bind(userId).first();
  return row !== null;
}

export function memberName(members: Member[], userId: string | null | undefined): string {
  if (!userId) return "unassigned";
  return members.find((m) => m.userId === userId)?.name ?? "unknown";
}
