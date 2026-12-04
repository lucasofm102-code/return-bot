import type { CommandHandler, ComponentHandler, ModalHandler } from "./context";

/** Slash commands by key ("task add", "tasks", ...). Each feature adds its own. */
export const commandHandlers: Record<string, CommandHandler> = {};

/** Buttons and menus by the action part of their custom_id ("undo", "vote", ...). */
export const componentHandlers: Record<string, ComponentHandler> = {};

/** Modal forms by the action part of their custom_id. */
export const modalHandlers: Record<string, ModalHandler> = {};
