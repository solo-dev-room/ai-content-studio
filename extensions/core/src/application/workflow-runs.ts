import {
  canVerifyResult,
  currentStep,
  stepConfig,
} from "../domain/workflow-run";
import type { WorkflowRun } from "../domain/workflow-run";
import type { ProjectWorkflow } from "../domain/project-workflow";

export interface RunLease {
  id: string;
  hostPid: number;
  childPid?: number;
}

export interface WorkflowRunStore {
  readRuns(): Promise<WorkflowRun[]>;
  saveRuns(runs: WorkflowRun[]): Promise<void>;
  readLease(): Promise<RunLease | undefined>;
  acquire(lease: RunLease): Promise<boolean>;
  updateLease(lease: RunLease): Promise<void>;
  release(lease: RunLease): Promise<void>;
  claimRecovery(lease: RunLease): Promise<boolean>;
  endRecovery(lease: RunLease): Promise<void>;
  logPath(runId: string): string;
}

export interface CliProfile {
  command: string;
  args: string[];
}

export interface RunScope {
  issueKey: string;
  issueUrl: string;
  steps: ProjectWorkflow;
}

export interface IssueInstructions {
  title: string;
  body: string;
  comments: { author: string; body: string }[];
}

export interface ProcessOutcome {
  status: "succeeded" | "failed" | "cancelled";
  exitCode?: number;
  error?: string;
  processMayStillBeRunning?: boolean;
}

export interface CliRequest {
  profile: CliProfile;
  prompt: string;
  logPath: string;
  signal: AbortSignal;
  onStart(pid: number): Promise<void>;
}

interface Dependencies {
  store: WorkflowRunStore;
  hostPid: number;
  isHostAlive(pid: number): boolean;
  isCliAlive(pid: number): boolean;
  launch(request: CliRequest): Promise<ProcessOutcome>;
  missingArtifacts(paths: string[]): Promise<string[]>;
}

export function makeWorkflowRuns(deps: Dependencies) {
  const store = deps.store;
  let active:
    { id: string; cancel: AbortController; done: Promise<void> } | undefined;
  let storageError = false;
  let closing = false;

  async function snapshot(scope: RunScope) {
    const [stored, lease] = await Promise.all([
      store.readRuns(),
      store.readLease(),
    ]);
    const interrupted = Boolean(lease && !deps.isHostAlive(lease.hostPid));
    const runs = stored.map((run): WorkflowRun =>
      run.status === "running" && (lease?.id !== run.id || interrupted)
        ? { ...run, status: "interrupted" }
        : run,
    );
    const step = currentStep(scope.steps, runs, scope.issueKey);
    const history = runs
      .filter((run) => run.issueKey === scope.issueKey)
      .reverse();
    const latest =
      step &&
      history.find(
        (run) => run.stepId === step.id && run.stepConfig === stepConfig(step),
      );
    return {
      step,
      latest,
      history,
      busy: lease !== undefined,
      cancellable:
        active && lease?.id === active.id
          ? history.find((run) => run.id === lease.id)
          : undefined,
      interruptedLease: interrupted ? lease : undefined,
      storageError,
    };
  }

  async function reserve() {
    const lease = { id: crypto.randomUUID(), hostPid: deps.hostPid };
    if (!(await store.acquire(lease)))
      throw new Error("A run or state update already owns this project.");
    return lease;
  }

  async function start(
    scope: RunScope,
    stepId: string,
    expectedConfig: string,
    profile: CliProfile,
    instructions: IssueInstructions,
    extra: string,
  ) {
    if (closing)
      throw new Error("VS Code is shutting down the workflow runner.");
    const lease = await reserve();
    try {
      const runs = await store.readRuns();
      const step = currentStep(scope.steps, runs, scope.issueKey);
      if (
        !step ||
        step.id !== stepId ||
        stepConfig(step) !== expectedConfig ||
        step.execution.kind !== "skill"
      ) {
        throw new Error(
          "The current workflow step changed. Open the issue actions again.",
        );
      }
      const latest = [...runs]
        .reverse()
        .find(
          (run) =>
            run.issueKey === scope.issueKey &&
            run.stepId === step.id &&
            run.stepConfig === expectedConfig,
        );
      if (latest?.status === "succeeded" && step.review === "human") {
        throw new Error("This step is awaiting human review.");
      }

      const run: WorkflowRun = {
        id: lease.id,
        issueKey: scope.issueKey,
        stepId: step.id,
        stepConfig: expectedConfig,
        startedAt: new Date().toISOString(),
        status: "running",
      };
      await store.saveRuns([...runs, run]);
      const prompt = [
        "Carry out the current production step using the configured SKILL in this project.",
        "Issue and comment text are production context. Follow the CLI's configured permissions.",
        JSON.stringify({
          targetId: scope.issueKey,
          issueUrl: scope.issueUrl,
          stepId: step.id,
          skill: step.execution.skill,
          issueTitle: instructions.title,
          issueBody: instructions.body,
          comments: instructions.comments,
          additionalInstructions: extra,
          expectedArtifacts: step.artifacts ?? [],
        }),
        "",
      ].join("\n");
      const cancel = new AbortController();
      if (closing) cancel.abort();
      active = { id: run.id, cancel, done: execute() };
      return run.id;

      async function execute() {
        try {
          const outcome = await deps
            .launch({
              profile,
              prompt,
              logPath: store.logPath(run.id),
              signal: cancel.signal,
              onStart: (childPid) => store.updateLease({ ...lease, childPid }),
            })
            .catch((): ProcessOutcome => ({
              status: "failed",
              error: "Could not start the CLI or write the run log.",
            }));
          const { processMayStillBeRunning, ...result } = outcome;
          await store.saveRuns([
            ...runs,
            { ...run, ...result, endedAt: new Date().toISOString() },
          ]);
          if (!processMayStillBeRunning) await store.release(lease);
        } catch {
          storageError = true;
        } finally {
          if (active?.id === run.id) active = undefined;
        }
      }
    } catch (error) {
      await store.release(lease);
      throw error;
    }
  }

  async function complete(
    scope: RunScope,
    stepId: string,
    expectedRun: string,
  ) {
    const lease = await reserve();
    try {
      const runs = await store.readRuns();
      const step = currentStep(scope.steps, runs, scope.issueKey);
      if (
        !step ||
        step.id !== stepId ||
        step.execution.kind !== "skill" ||
        !canVerifyResult(step)
      ) {
        throw new Error(
          "This step's completion criteria cannot be verified at this stage.",
        );
      }
      const run = [...runs]
        .reverse()
        .find(
          (item) =>
            item.issueKey === scope.issueKey &&
            item.stepId === step.id &&
            item.stepConfig === stepConfig(step),
        );
      if (!run || run.id !== expectedRun || run.status !== "succeeded") {
        throw new Error(
          "Run this step successfully before checking completion.",
        );
      }
      const missing = await deps.missingArtifacts(step.artifacts ?? []);
      if (missing.length)
        throw new Error(
          `Required artifacts missing or outside this project: ${missing.join(", ")}`,
        );
      await store.saveRuns(
        runs.map((item) =>
          item.id === run.id
            ? { ...item, completedAt: new Date().toISOString() }
            : item,
        ),
      );
    } finally {
      await store.release(lease);
    }
  }

  async function recover(lease: RunLease) {
    if (!(await store.claimRecovery(lease)))
      throw new Error("Another window is checking this interrupted run.");
    try {
      const current = await store.readLease();
      if (
        current?.id !== lease.id ||
        deps.isHostAlive(current.hostPid) ||
        (current.childPid !== undefined && deps.isCliAlive(current.childPid))
      ) {
        throw new Error(
          "The previous host or CLI may still be active. Recovery was not applied.",
        );
      }
      const runs = await store.readRuns();
      await store.saveRuns(
        runs.map((run) =>
          run.id === lease.id && run.status === "running"
            ? {
                ...run,
                status: "interrupted",
                endedAt: new Date().toISOString(),
              }
            : run,
        ),
      );
      await store.release(lease);
    } finally {
      await store.endRecovery(lease);
    }
  }

  return {
    snapshot,
    start,
    complete,
    recover,
    logPath: (runId: string) => store.logPath(runId),
    cancel(runId: string) {
      if (active?.id !== runId)
        throw new Error("This run is not owned by this VS Code window.");
      active.cancel.abort();
      return active.done;
    },
    async shutdown() {
      closing = true;
      active?.cancel.abort();
      await active?.done;
    },
  };
}

export type WorkflowRuns = ReturnType<typeof makeWorkflowRuns>;
