/** /graph <chart>: posts one of the four charts. */
import { CHART_KINDS, CHART_TITLES, chartUrlFor, type ChartKind } from "../charts-data";
import { ACCENT_INT, ephemeral, reply } from "../discord/responses";
import type { CommandHandler } from "./context";

const graphCommand: CommandHandler = async (ctx, options) => {
  const kind = options.string("chart") as ChartKind | undefined;
  if (!kind || !CHART_KINDS.includes(kind)) return ephemeral("Pick a chart.");
  const url = await chartUrlFor(ctx.deps, kind);
  return reply("", { embeds: [{ title: CHART_TITLES[kind], image: { url }, color: ACCENT_INT }] });
};

export const graphCommands: Record<string, CommandHandler> = { graph: graphCommand };
