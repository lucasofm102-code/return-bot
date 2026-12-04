/**
 * Buttons and menus carry their action and IDs inside custom_id ("undo:41", "vote:3:high"),
 * so the bot keeps no in-memory state and old buttons keep working after a deploy.
 */

const MAX_CUSTOM_ID = 100;

export function customId(action: string, ...args: Array<string | number>): string {
  for (const part of [action, ...args.map(String)]) {
    if (part.includes(":")) throw new Error(`custom_id parts may not contain ":" (${part})`);
  }
  const id = [action, ...args].join(":");
  if (id.length > MAX_CUSTOM_ID) throw new Error(`custom_id too long: ${id}`);
  return id;
}

export function parseCustomId(id: string): { action: string; args: string[] } {
  const [action = "", ...args] = id.split(":");
  return { action, args };
}
