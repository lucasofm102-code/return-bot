import type { Deps } from "../deps";

export interface StepOptions {
  /** Extra attempts after the first (default 3). */
  retries?: number;
  /** e.g. "10 minutes" (default). */
  timeout?: `${number} ${"seconds" | "minutes"}`;
}

/**
 * The slice of Cloudflare's WorkflowStep that jobs use. In production each call is a durable
 * Workflow step (retried, and not repeated once it has succeeded); tests run steps directly.
 */
export interface StepRunner {
  do<T>(name: string, fn: () => Promise<T>, opts?: StepOptions): Promise<T>;
}

export interface JobContext {
  deps: Deps;
  step: StepRunner;
  instanceId: string;
}

export interface JobHandler<P> {
  run(params: P, ctx: JobContext): Promise<void>;
  /** Called once retries are exhausted, to tell the person what happened. */
  onFailure?(params: P, ctx: JobContext, error: unknown): Promise<void>;
}

/** Runs each step immediately, once. Used by tests. */
export const immediateSteps: StepRunner = {
  do: (_name, fn) => fn(),
};
