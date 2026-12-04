/**
 * The Cloudflare Workflow that runs every Claude job. Interaction handlers answer Discord
 * within 3 seconds with a deferred response, then start an instance of this Workflow, which
 * calls Claude in a durable, retried step and edits the original reply when done.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { ClaudeFatalError } from "../claude/client";
import { createDeps } from "../deps";
import type { Env } from "../env";
import { runJob } from "./registry";
import type { StepRunner } from "./runtime";
import type { JobParams } from "./types";

export function cloudflareSteps(step: WorkflowStep): StepRunner {
  return {
    do<T>(name: string, fn: () => Promise<T>, opts?: Parameters<StepRunner["do"]>[2]): Promise<T> {
      const run = async () => {
        try {
          return await fn();
        } catch (err) {
          if (err instanceof ClaudeFatalError) throw new NonRetryableError(err.message);
          throw err;
        }
      };
      // Step results must be serialisable; our jobs only return plain data.
      return step.do(
        name,
        { retries: { limit: opts?.retries ?? 3, delay: "10 seconds", backoff: "exponential" }, timeout: opts?.timeout ?? "10 minutes" },
        run as () => Promise<never>,
      ) as Promise<T>;
    },
  };
}

export class ClaudeWorkflow extends WorkflowEntrypoint<Env, JobParams> {
  override async run(event: Readonly<WorkflowEvent<JobParams>>, step: WorkflowStep): Promise<void> {
    const deps = createDeps(this.env);
    await runJob(event.payload, { deps, step: cloudflareSteps(step), instanceId: event.instanceId });
  }
}
