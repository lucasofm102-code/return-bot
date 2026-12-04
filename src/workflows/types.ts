/** Where a job sends its answer: the interaction that started it (token valid for 15 minutes). */
export interface InteractionRef {
  token: string;
  channelId?: string;
  userId: string;
  ephemeral?: boolean;
}

/** Every kind of Claude job, by type name. Each feature adds its own entry. */
export interface JobMap {
  /** A check-in or /task update (src/checkin/job.ts). */
  checkin: { checkinId: number; interaction: InteractionRef };
  /** The morning post in #check-in (src/checkin/morning.ts). */
  morning_post: { date: string };
  /** The weekly report and priority vote (src/weekly/job.ts). */
  weekly_report: { date: string; reportKey: string };
  /** Notes from an uploaded call transcript (src/notes/job.ts). */
  notes: { noteId: number; interaction: InteractionRef };
}

export type JobType = keyof JobMap;
export type JobParams = { [K in JobType]: { type: K } & JobMap[K] }[JobType];
