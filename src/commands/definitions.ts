/**
 * Slash command definitions, registered on the server by scripts/register-commands.ts during
 * each Workers Build. No Worker-only imports here: the script runs in Node.
 */
import type { RESTPutAPIApplicationGuildCommandsJSONBody } from "discord-api-types/v10";

export interface CommandConfig {
  expenseCategories: string[];
}

export function commandDefinitions(_config: CommandConfig): RESTPutAPIApplicationGuildCommandsJSONBody {
  return [];
}
