/** Where a job sends its answer: the interaction that started it (token valid for 15 minutes). */
export interface InteractionRef {
  token: string;
  channelId?: string;
  userId: string;
  ephemeral?: boolean;
}

/**
 * Every kind of Claude job, by type name. Each feature adds its own entry, e.g.
 * `checkin: { checkinId: number; interaction: InteractionRef }`.
 */
export interface JobMap {}

export type JobType = keyof JobMap;
export type JobParams = { [K in JobType]: { type: K } & JobMap[K] }[JobType];
