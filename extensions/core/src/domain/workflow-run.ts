import type { ProjectWorkflow, WorkflowStep } from "./project-workflow";

export type RunStatus =
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timed-out"
  | "interrupted";

export interface WorkflowRun {
  id: string;
  issueKey: string;
  stepId: string;
  stepConfig: string;
  status: RunStatus;
  startedAt: string;
  endedAt?: string;
  completedAt?: string;
  exitCode?: number;
  error?: string;
}

export function stepConfig(step: WorkflowStep) {
  return JSON.stringify(step);
}

export function currentStep(
  steps: ProjectWorkflow,
  runs: WorkflowRun[],
  issueKey: string,
) {
  return steps.find(
    (step) =>
      !runs.some(
        (run) =>
          run.issueKey === issueKey &&
          run.stepId === step.id &&
          run.stepConfig === stepConfig(step) &&
          run.completedAt !== undefined,
      ),
  );
}

export function canVerifyResult(step: WorkflowStep) {
  return (
    step.review === "none" &&
    step.completion.every(
      (condition) =>
        condition === "succeeded" || condition === "result-verified",
    ) &&
    Boolean(step.artifacts?.length)
  );
}
