/** The priority vote menus ("vote:<poll>:high|low") and the "Show my vote" button. */
import { ephemeral } from "../discord/responses";
import { getPoll, picksSummary, recordVote, voterPicks, type Choice } from "../weekly/vote";
import type { ComponentHandler } from "./context";

const voteMenu: ComponentHandler = async (ctx, args) => {
  const pollId = Number(args[0]);
  const choice = args[1] as Choice;
  if (!Number.isInteger(pollId) || (choice !== "high" && choice !== "low")) return ephemeral("That menu is broken.");
  const values = "values" in ctx.interaction.data ? (ctx.interaction.data.values as string[]) : [];
  const result = await recordVote(ctx.deps, pollId, ctx.user.id, choice, values);
  if (!result.ok) return ephemeral(result.message);
  const poll = await getPoll(ctx.deps.db, pollId);
  return ephemeral(picksSummary(result.picks, poll!.closesAt));
};

const myVote: ComponentHandler = async (ctx, args) => {
  const poll = await getPoll(ctx.deps.db, Number(args[0]));
  if (!poll) return ephemeral("That vote no longer exists.");
  const picks = await voterPicks(ctx.deps.db, poll.id, ctx.user.id);
  if (poll.status === "closed") return ephemeral("This vote has closed.");
  return ephemeral(picksSummary(picks, poll.closesAt));
};

export const voteComponents: Record<string, ComponentHandler> = {
  vote: voteMenu,
  "vote-mine": myVote,
};
