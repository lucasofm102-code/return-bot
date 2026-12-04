import { proposalAppliers } from "../proposals";
import { adminCommands, adminModals } from "./admin";
import { checkinCommands, checkinComponents, checkinModals } from "./checkin";
import type { CommandHandler, ComponentHandler, ModalHandler } from "./context";
import { decisionApplier, decisionCommands } from "./decisions";
import { expenseApplier, expenseCommands } from "./expenses";
import { graphCommands } from "./graph";
import { addAllProposals, notesCommands, taskApplier } from "./notes";
import { proposalComponents, proposalVerbs } from "./proposals";
import { voteComponents } from "./vote";
import { setupCommand } from "./setup";
import { taskCommands, taskComponents } from "./tasks";

/** Slash commands by key ("task add", "tasks", ...). Each feature adds its own. */
export const commandHandlers: Record<string, CommandHandler> = {
  ...taskCommands,
  ...adminCommands,
  ...graphCommands,
  ...checkinCommands,
  ...expenseCommands,
  ...decisionCommands,
  ...notesCommands,
  setup: setupCommand,
};

/** Buttons and menus by the action part of their custom_id ("undo", "vote", ...). */
export const componentHandlers: Record<string, ComponentHandler> = {
  ...taskComponents,
  ...checkinComponents,
  ...proposalComponents,
  ...voteComponents,
};

/** Modal forms by the action part of their custom_id. */
export const modalHandlers: Record<string, ModalHandler> = {
  ...adminModals,
  ...checkinModals,
};

/** What Confirm does for each kind of proposal. */
proposalAppliers.decision = decisionApplier;
proposalAppliers.expense = expenseApplier;
proposalAppliers.task = taskApplier;
proposalVerbs.all = addAllProposals;
