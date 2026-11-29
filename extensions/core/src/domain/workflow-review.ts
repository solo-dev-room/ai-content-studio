import type { WorkflowStep } from "./project-workflow";
import type { WorkflowRun } from "./workflow-run";

export interface ReviewReference {
  provider: string;
  target: string;
}

export interface ReviewState {
  reference: ReviewReference;
  revision: string;
  phase: "draft" | "open" | "closed" | "finalized";
  approved: boolean;
  changesRequested: boolean;
  finalVersion?: string;
}

export interface WorkflowReview {
  issueKey: string;
  stepId: string;
  stepConfig: string;
  reference: ReviewReference;
  completion?: {
    revision: string;
    finalVersion?: string;
    completedAt: string;
  };
}

export interface RevisionContext {
  review: ReviewState;
  comments: { author: string; body: string; location?: string }[];
}

export function sameReview(a: ReviewReference, b: ReviewReference) {
  return a.provider === b.provider && a.target === b.target;
}

export function assertReviewRevision(
  expected: ReviewState,
  current: ReviewState,
) {
  if (
    !sameReview(expected.reference, current.reference) ||
    expected.revision !== current.revision ||
    expected.phase !== current.phase
  ) {
    throw new Error(
      "The review target changed. Reopen the review and check the current revision.",
    );
  }
}

export function waitingForRevision(
  latest: WorkflowRun | undefined,
  review: ReviewState,
) {
  return (
    latest?.revises !== undefined &&
    sameReview(latest.revises.reference, review.reference) &&
    latest.revises.revision === review.revision
  );
}

export function assertRevisionReady(
  latest: WorkflowRun | undefined,
  review: ReviewState,
) {
  if (waitingForRevision(latest, review)) {
    throw new Error(
      "Publish a new revision for this review after the correction request.",
    );
  }
}

export function assertReviewCompletion(
  step: WorkflowStep,
  latest: WorkflowRun | undefined,
  review: ReviewState,
) {
  assertRevisionReady(latest, review);
  if (review.phase !== "open" && review.phase !== "finalized") {
    throw new Error("The review target must be open for review or finalized.");
  }
  if (
    (latest && latest.status !== "succeeded") ||
    (step.completion.includes("succeeded") && !latest)
  ) {
    throw new Error(
      "The latest CLI attempt must succeed before completing the step.",
    );
  }
  if (
    step.completion.includes("approved") &&
    (!review.approved || review.changesRequested)
  ) {
    throw new Error("The current revision needs human approval.");
  }
  if (step.completion.includes("artifact-confirmed") && !review.finalVersion) {
    throw new Error(
      "Finalize the approved artifact before completing the step.",
    );
  }
}
