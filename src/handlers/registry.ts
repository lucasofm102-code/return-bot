import { adminCommands, adminModals } from "./admin";
import type { CommandHandler, ComponentHandler, ModalHandler } from "./context";
import { graphCommands } from "./graph";
import { setupCommand } from "./setup";
import { taskCommands, taskComponents } from "./tasks";

/** Slash commands by key ("task add", "tasks", ...). Each feature adds its own. */
export const commandHandlers: Record<string, CommandHandler> = {
  ...taskCommands,
  ...adminCommands,
  ...graphCommands,
  setup: setupCommand,
};

/** Buttons and menus by the action part of their custom_id ("undo", "vote", ...). */
export const componentHandlers: Record<string, ComponentHandler> = {
  ...taskComponents,
};

/** Modal forms by the action part of their custom_id. */
export const modalHandlers: Record<string, ModalHandler> = {
  ...adminModals,
};
