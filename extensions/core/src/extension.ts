import * as vscode from "vscode";
import { activate as createSmokeApi } from "./activate";
import { createProductionIssues } from "./application/production-issues";
import { createGitHubReviewSource } from "./infrastructure/github-review-source";
import { createGitHubIssueSource } from "./infrastructure/github-issue-source";
import {
  connectGitHub,
  readGitHubAccessToken,
  resolveWorkspaceRepository,
} from "./infrastructure/vscode-github";
import { readWorkspaceWorkflow } from "./infrastructure/vscode-project-settings";
import {
  cliProfile,
  makeWorkspaceRuns,
} from "./infrastructure/vscode-workflow-runs";
import { readWorkflowRunLog } from "./infrastructure/workflow-run-log";
import { createProductionIssuesView } from "./ui/production-issues-view";
import { createProjectWorkflowView } from "./ui/project-workflow-view";
import { registerWorkflowRunActions } from "./ui/workflow-run-actions";
import { openSmokeView } from "./webview";

let workspaceRuns: ReturnType<typeof makeWorkspaceRuns> | undefined;

export function activate(context: vscode.ExtensionContext) {
  const issues = createProductionIssues(
    resolveWorkspaceRepository,
    createGitHubIssueSource(readGitHubAccessToken),
  );
  workspaceRuns = makeWorkspaceRuns(context.globalStorageUri);
  context.subscriptions.push(
    createProductionIssuesView(issues, connectGitHub),
    registerWorkflowRunActions(
      issues,
      workspaceRuns,
      cliProfile,
      readWorkflowRunLog,
      createGitHubReviewSource(readGitHubAccessToken),
    ),
    createProjectWorkflowView(readWorkspaceWorkflow),
    vscode.commands.registerCommand("ai-content-studio.openSmokeView", () =>
      openSmokeView(context.extensionUri),
    ),
  );
  return createSmokeApi();
}

export async function deactivate() {
  await workspaceRuns?.shutdown();
}
