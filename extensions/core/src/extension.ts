import * as vscode from "vscode";
import { activate as createSmokeApi } from "./activate";
import { createProductionIssues } from "./application/production-issues";
import { createGitHubIssueSource } from "./infrastructure/github-issue-source";
import {
  connectGitHub,
  readGitHubAccessToken,
  resolveWorkspaceRepository,
} from "./infrastructure/vscode-github";
import { readWorkspaceWorkflow } from "./infrastructure/vscode-project-settings";
import { createProductionIssuesView } from "./ui/production-issues-view";
import { createProjectWorkflowView } from "./ui/project-workflow-view";
import { openSmokeView } from "./webview";

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    createProductionIssuesView(
      createProductionIssues(
        resolveWorkspaceRepository,
        createGitHubIssueSource(readGitHubAccessToken),
      ),
      connectGitHub,
    ),
    createProjectWorkflowView(readWorkspaceWorkflow),
    vscode.commands.registerCommand("ai-content-studio.openSmokeView", () =>
      openSmokeView(context.extensionUri),
    ),
  );
  return createSmokeApi();
}
