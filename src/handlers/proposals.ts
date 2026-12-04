/** Confirm and Dismiss buttons on proposals ("prop:ok:<id>", "prop:no:<id>"). */
import { afterChange } from "../after-change";
import { ephemeral, updateMessage } from "../discord/responses";
import {
  claimProposal,
  getProposal,
  KIND_LABEL,
  markProposalHandled,
  proposalAppliers,
  releaseProposal,
  setProposalEntity,
  type Proposal,
} from "../proposals";
import type { ComponentHandler, HandlerContext } from "./context";
import type { APIMessageComponentInteraction } from "discord-api-types/v10";

function alreadyHandled(p: Proposal): string {
  const who = p.resolvedBy ? ` by <@${p.resolvedBy}>` : "";
  return p.status === "confirmed"
    ? `P${p.id} was already confirmed${who}${p.entityId ? ` (${KIND_LABEL[p.kind]} #${p.entityId})` : ""}.`
    : `P${p.id} was already dismissed${who}.`;
}

async function confirm(ctx: HandlerContext<APIMessageComponentInteraction>, proposal: Proposal) {
  const { deps } = ctx;
  const applier = proposalAppliers[proposal.kind];
  if (!applier) return ephemeral(`Confirming ${KIND_LABEL[proposal.kind]}s isn't available yet. Nothing was saved.`);
  if (!(await claimProposal(deps.db, proposal.id, "confirmed", ctx.user.id, deps.now().toISOString()))) {
    const fresh = await getProposal(deps.db, proposal.id);
    return ephemeral(fresh ? alreadyHandled(fresh) : "That proposal no longer exists.");
  }
  let result;
  try {
    result = await applier(deps, proposal, ctx.user.id);
  } catch (err) {
    await releaseProposal(deps.db, proposal.id);
    throw err;
  }
  if (!result.ok) {
    await releaseProposal(deps.db, proposal.id);
    return ephemeral(`I couldn't save P${proposal.id}: ${result.message}`);
  }
  await setProposalEntity(deps.db, proposal.id, result.entityId);
  ctx.waitUntil(afterChange(deps, result.batchId));
  if (result.after) ctx.waitUntil(result.after().catch((err) => console.error("Follow-up after confirming failed", err)));
  return updateMessage({ components: markProposalHandled(ctx.interaction.message.components, proposal.id, `✓ P${proposal.id}: ${result.label}`) as never });
}

async function dismiss(ctx: HandlerContext<APIMessageComponentInteraction>, proposal: Proposal) {
  if (!(await claimProposal(ctx.deps.db, proposal.id, "dismissed", ctx.user.id, ctx.deps.now().toISOString()))) {
    const fresh = await getProposal(ctx.deps.db, proposal.id);
    return ephemeral(fresh ? alreadyHandled(fresh) : "That proposal no longer exists.");
  }
  return updateMessage({ components: markProposalHandled(ctx.interaction.message.components, proposal.id, `Dismissed P${proposal.id}`) as never });
}

/** Extra verbs added by later features (e.g. "all" for call notes). */
export const proposalVerbs: Record<string, ComponentHandler> = {};

const proposalButton: ComponentHandler = async (ctx, args) => {
  const [verb, rawId] = args;
  const extra = verb ? proposalVerbs[verb] : undefined;
  if (extra) return extra(ctx, args.slice(1));
  const id = Number(rawId);
  if (!Number.isInteger(id)) return ephemeral("That button is broken.");
  const proposal = await getProposal(ctx.deps.db, id);
  if (!proposal) return ephemeral("That proposal no longer exists.");
  if (proposal.status !== "pending") return ephemeral(alreadyHandled(proposal));
  if (verb === "ok") return confirm(ctx, proposal);
  if (verb === "no") return dismiss(ctx, proposal);
  return ephemeral("That button is broken.");
};

export const proposalComponents: Record<string, ComponentHandler> = { prop: proposalButton };
