import * as vscode from "vscode";
import { ProductionIssuesError } from "../application/production-issues";
import type { ProductionIssues } from "../application/production-issues";
import { buildWorkflowPrompt } from "../application/workflow-runs";
import type {
  CliProfile,
  IssueInstructions,
} from "../application/workflow-runs";
import type {
  ProjectRepository,
  ProductionIssue,
} from "../domain/production-issue";
import type { WorkflowStep } from "../domain/project-workflow";
import type { GitHubReviewSource } from "../infrastructure/github-review-source";
import { openGitHubReview, type ReviewPreview } from "./github-review-actions";
import { canVerifyResult, stepConfig } from "../domain/workflow-run";
import type { WorkflowRun } from "../domain/workflow-run";
import type { WorkspaceRuns } from "../infrastructure/vscode-workflow-runs";

const logScheme = "ai-content-studio-run-log";
const previewScheme = "ai-content-studio-run-preview";
export const manageWorkflowCommand = "ai-content-studio.manageWorkflowRun";

const statuses: Record<WorkflowRun["status"], string> = {
  running: "Running",
  succeeded: "CLI succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  "timed-out": "Timed out",
  interrupted: "Interrupted",
};

function runStatus(run: WorkflowRun) {
  if (run.completedAt) return "Step completed";
  return `${statuses[run.status]}${run.error ? ` — ${run.error}` : ""}`;
}

interface Action extends vscode.QuickPickItem {
  run?(): Promise<void>;
}

export function registerWorkflowRunActions(
  issues: ProductionIssues,
  workspace: WorkspaceRuns,
  cliProfile: (alias: string) => CliProfile,
  readWorkflowRunLog: (path: string) => Promise<string>,
  reviewSource: GitHubReviewSource,
): vscode.Disposable {
  const knownLogs = new Map<string, string>();
  const previews = new Map<string, string>();
  const logChanged = new vscode.EventEmitter<vscode.Uri>();

  async function showLog(run: WorkflowRun, path: string) {
    const uri = vscode.Uri.from({
      scheme: logScheme,
      path: `/Run-${run.id}.log`,
    });
    knownLogs.set(uri.toString(), path);
    if (
      vscode.workspace.textDocuments.some(
        (doc) => doc.uri.toString() === uri.toString(),
      )
    )
      logChanged.fire(uri);
    await vscode.window.showTextDocument(
      await vscode.workspace.openTextDocument(uri),
      {
        preview: true,
        viewColumn: vscode.ViewColumn.Beside,
      },
    );
  }

  async function showPreview(name: string, text: string) {
    const preview = vscode.Uri.from({
      scheme: previewScheme,
      path: `/${crypto.randomUUID()}/${name}`,
    });
    previews.set(preview.toString(), text);
    try {
      await vscode.window.showTextDocument(
        await vscode.workspace.openTextDocument(preview),
        { preview: true, viewColumn: vscode.ViewColumn.Beside },
      );
    } catch (error) {
      previews.delete(preview.toString());
      throw error;
    }
  }

  const reviewPreview: ReviewPreview = async (
    scope,
    step,
    profile,
    instructions,
    extra,
    revision,
  ) => {
    await showPreview(
      "CLI-input.txt",
      buildWorkflowPrompt(scope, step, instructions, extra, revision),
    );
    const boundary =
      profile.contextAccess === "external-sandbox"
        ? "Externally configured sandbox. The extension cannot verify its permissions."
        : profile.contextAccess
          ? `Managed sandbox: ${profile.contextAccess}.`
          : "Custom CLI profile. GitHub text is excluded.";
    const decision = await vscode.window.showWarningMessage(
      `Review the CLI input in the editor before running. ${boundary}`,
      "Send and run",
    );
    return decision === "Send and run";
  };

  return vscode.Disposable.from(
    logChanged,
    vscode.workspace.registerTextDocumentContentProvider(previewScheme, {
      provideTextDocumentContent: (uri) => previews.get(uri.toString()),
    }),
    vscode.workspace.registerTextDocumentContentProvider(logScheme, {
      onDidChange: logChanged.event,
      async provideTextDocumentContent(uri) {
        const path = knownLogs.get(uri.toString());
        if (!path) return "Open this log from an issue's Workflow Run actions.";
        return readWorkflowRunLog(path).catch(
          () => "Could not read this local workflow log.",
        );
      },
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === logScheme) knownLogs.delete(doc.uri.toString());
      if (doc.uri.scheme === previewScheme) previews.delete(doc.uri.toString());
    }),
    vscode.commands.registerCommand(
      manageWorkflowCommand,
      async (item?: {
        repository: ProjectRepository;
        issue: ProductionIssue;
      }) => {
        if (!item) {
          void vscode.window.showInformationMessage(
            "Open Workflow Run from an issue in AI Content Studio Issues.",
          );
          return;
        }
        const { repository, issue } = item;
        try {
          const { runs, scope, workflowReady } = await workspace.forIssue(
            repository,
            issue.number,
          );
          const state = await runs.snapshot(scope);
          const { step, latest } = state;
          const actions: Action[] = [];
          let hint = !workflowReady
            ? "Open a valid .ai-workflow/project.yml to run a step."
            : !step
              ? "All configured steps are complete."
              : step.execution.kind !== "skill"
                ? "This step requires a dedicated extension."
                : latest
                  ? runStatus(latest)
                  : "Ready to run.";
          if (state.busy)
            hint = "This project has an active or interrupted run.";
          if (state.recoverableLease?.awaitingStopConfirmation)
            hint =
              "Waiting for you to confirm the CLI and its subprocesses have stopped.";
          if (
            latest?.status === "succeeded" &&
            step?.review === "human" &&
            !state.busy
          )
            hint = "CLI succeeded. This step is awaiting human review.";
          if (state.storageError)
            hint =
              "Could not persist the final run state. Check local storage before restarting VS Code.";
          actions.push({ label: hint });

          if (state.cancellable) {
            const id = state.cancellable.id;
            actions.push({
              label: "Cancel running CLI",
              run: () => runs.cancel(id),
            });
          }
          if (state.recoverableLease) {
            const lease = state.recoverableLease;
            actions.push({
              label: lease.awaitingStopConfirmation
                ? "Confirm CLI stopped and release reservation"
                : "Recover interrupted run",
              detail:
                "Check that the CLI and its subprocesses have stopped before releasing the reservation.",
              run: async () => {
                const choice = await vscode.window.showWarningMessage(
                  "Confirm only after checking that the CLI and any subprocesses it started have stopped.",
                  { modal: true },
                  "The CLI and subprocesses are stopped",
                );
                if (choice === "The CLI and subprocesses are stopped")
                  await runs.recover(lease);
              },
            });
          }
          const savedReview = (candidate: WorkflowStep) =>
            state.reviews.find((record) => record.stepId === candidate.id);
          for (const reviewStep of scope.steps.filter(
            (candidate) =>
              candidate.review === "human" &&
              (candidate.id === step?.id || savedReview(candidate)),
          )) {
            const linked = savedReview(reviewStep);
            if (!linked && state.busy) continue;
            actions.push({
              label: linked
                ? `Review: ${reviewStep.name}`
                : `Link pull request: ${reviewStep.name}`,
              description: linked?.reference.target,
              run: () =>
                openGitHubReview({
                  source: reviewSource,
                  repository,
                  step: reviewStep,
                  linked,
                  current: reviewStep.id === step?.id,
                  runs,
                  fresh: async () => {
                    const fresh = await workspace.forIssue(
                      repository,
                      issue.number,
                    );
                    if (fresh.runs !== runs || !fresh.workflowReady)
                      throw new Error(
                        "The project changed. Open Workflow Run again.",
                      );
                    return fresh;
                  },
                  showPreview,
                  reviewPreview,
                  cliProfile,
                }),
            });
          }
          if (step?.execution.kind === "skill" && !state.busy) {
            const expected = stepConfig(step);
            if (
              !savedReview(step) &&
              !(latest?.status === "succeeded" && step.review === "human")
            ) {
              const alias = step.execution.ai;
              actions.push({
                label: latest ? "Re-run current step" : "Run current step",
                description: step.name,
                run: async () => {
                  const profile = cliProfile(alias);
                  const extra = await vscode.window.showInputBox({
                    title: `Run ${step.name}`,
                    prompt:
                      "Optional trusted instructions from you. Press Enter to continue, or Esc to cancel.",
                    ignoreFocusOut: true,
                  });
                  if (extra === undefined) return;
                  const context: IssueInstructions = { comments: [] };
                  if (profile.contextAccess) {
                    const detail = await vscode.window.withProgress(
                      {
                        location: vscode.ProgressLocation.Notification,
                        title: "Reading GitHub issue and comments",
                        cancellable: true,
                      },
                      (_, token) => {
                        const controller = new AbortController();
                        const subscription = token.onCancellationRequested(() =>
                          controller.abort(),
                        );
                        if (token.isCancellationRequested) controller.abort();
                        return issues
                          .details(repository, issue.number, controller.signal)
                          .finally(() => subscription.dispose());
                      },
                    );
                    const entries = [
                      {
                        label: `Issue title and description — ${detail.author}`,
                        description: detail.title,
                        include: () => {
                          context.title = detail.title;
                          context.body = detail.body;
                        },
                      },
                      ...detail.comments.map((comment) => ({
                        label: `Comment — ${comment.author}`,
                        description: comment.updatedAt,
                        detail: comment.body
                          .split(/\r?\n/)
                          .find((line) => line.trim())
                          ?.slice(0, 150),
                        include: () =>
                          context.comments.push({
                            author: comment.author,
                            body: comment.body,
                          }),
                      })),
                    ];
                    const selected = await vscode.window.showQuickPick(
                      entries,
                      {
                        canPickMany: true,
                        title: "Choose GitHub text to include (optional)",
                        placeHolder:
                          "Nothing is selected by default. Select only material you trust as reference.",
                      },
                    );
                    if (selected === undefined) return;
                    for (const entry of selected) entry.include();
                  }
                  if (
                    !(await reviewPreview(scope, step, profile, context, extra))
                  )
                    return;
                  const fresh = await workspace.forIssue(
                    repository,
                    issue.number,
                  );
                  if (fresh.runs !== runs || !fresh.workflowReady)
                    throw new Error(
                      "The project changed. Open the issue actions again.",
                    );
                  await runs.start(
                    fresh.scope,
                    step.id,
                    expected,
                    profile,
                    context,
                    extra,
                  );
                  void vscode.window.showInformationMessage(
                    "CLI started. Reopen Workflow Run to check status, open its log or cancel.",
                  );
                },
              });
            }
            if (latest?.status === "succeeded" && canVerifyResult(step)) {
              actions.push({
                label: "Check artifacts and complete step",
                run: async () => {
                  const fresh = await workspace.forIssue(
                    repository,
                    issue.number,
                  );
                  if (fresh.runs !== runs || !fresh.workflowReady)
                    throw new Error(
                      "The project changed. Open the issue actions again.",
                    );
                  await runs.complete(fresh.scope, step.id, latest.id);
                  void vscode.window.showInformationMessage(
                    "Artifacts verified. The step is complete.",
                  );
                },
              });
            }
          }

          for (const run of state.history) {
            actions.push({
              label: `Open log: ${run.stepId}`,
              description: runStatus(run),
              detail: run.startedAt,
              run: () => showLog(run, runs.logPath(run.id)),
            });
            if (run.status !== "running" && !state.busy)
              actions.push({
                label: `Delete log: ${run.stepId}`,
                detail: run.startedAt,
                run: async () => {
                  const result = await vscode.window.showWarningMessage(
                    "Permanently delete this run's local CLI log? The run history will remain.",
                    { modal: true },
                    "Delete log",
                  );
                  if (result !== "Delete log") return;
                  await runs.deleteLog(scope, run.id);
                  logChanged.fire(
                    vscode.Uri.from({
                      scheme: logScheme,
                      path: `/Run-${run.id}.log`,
                    }),
                  );
                },
              });
          }
          const selection = await vscode.window.showQuickPick(actions, {
            title: `Workflow Run — #${issue.number}${step ? ` · ${step.name}` : ""}`,
            placeHolder: "Choose an action or an attempt log.",
          });
          await selection?.run?.();
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") return;
          const message =
            error instanceof ProductionIssuesError
              ? "Could not resolve or read the GitHub issue. Check the Issues view and sign-in."
              : error instanceof Error
                ? error.message
                : "Could not manage the workflow run.";
          void vscode.window.showErrorMessage(message);
        }
      },
    ),
  );
}
