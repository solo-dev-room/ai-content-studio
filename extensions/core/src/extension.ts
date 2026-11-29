import * as vscode from "vscode";
import { activate as createSmokeApi } from "./activate";
import { readWorkspaceWorkflow } from "./infrastructure/vscode-project-settings";
import { createProjectWorkflowView } from "./ui/project-workflow-view";
import { openSmokeView } from "./webview";

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    createProjectWorkflowView(readWorkspaceWorkflow),
    vscode.commands.registerCommand("ai-content-studio.openSmokeView", () =>
      openSmokeView(context.extensionUri),
    ),
  );
  return createSmokeApi();
}
