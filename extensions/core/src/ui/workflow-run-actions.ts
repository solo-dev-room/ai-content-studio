import * as vscode from "vscode";
import { ProductionIssuesError } from "../application/production-issues";
import type { ProductionIssues } from "../application/production-issues";
import type { CliProfile } from "../application/workflow-runs";
import type {
  ProjectRepository,
  ProductionIssue,
} from "../domain/production-issue";
import { canVerifyResult, stepConfig } from "../domain/workflow-run";
import type { WorkflowRun } from "../domain/workflow-run";
import type { WorkspaceRuns } from "../infrastructure/vscode-workflow-runs";

const logScheme = "ai-content-studio-run-log";
export const manageWorkflowCommand = "ai-content-studio.manageWorkflowRun";

const statuses: Record<WorkflowRun["status"], string> = {
  running: "Running",
  succeeded: "CLI succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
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
): vscode.Disposable {
  const knownLogs = new Map<string, string>();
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

  return vscode.Disposable.from(
    logChanged,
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
          if (state.interruptedLease) {
            const lease = state.interruptedLease;
            actions.push({
              label: "Recover interrupted run",
              detail:
                "Release the previous host's reservation after checking that its CLI has stopped.",
              run: async () => {
                const choice = await vscode.window.showWarningMessage(
                  "Recover the interrupted run only after confirming the previously launched CLI is stopped.",
                  { modal: true },
                  "The CLI is stopped",
                );
                if (choice === "The CLI is stopped") await runs.recover(lease);
              },
            });
          }
          if (step?.execution.kind === "skill" && !state.busy) {
            const expected = stepConfig(step);
            if (!(latest?.status === "succeeded" && step.review === "human")) {
              const alias = step.execution.ai;
              actions.push({
                label: latest ? "Re-run current step" : "Run current step",
                description: step.name,
                run: async () => {
                  const profile = cliProfile(alias);
                  const extra = await vscode.window.showInputBox({
                    title: `Run ${step.name}`,
                    prompt:
                      "Optional additional instructions for the CLI. Press Enter to run, or Esc to cancel.",
                    ignoreFocusOut: true,
                  });
                  if (extra === undefined) return;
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
                    detail,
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
