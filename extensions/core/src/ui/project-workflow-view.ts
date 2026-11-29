import * as vscode from "vscode";
import { configPath } from "../application/load-project-workflow";
import type { WorkflowState } from "../application/load-project-workflow";

const viewId = "ai-content-studio.projectWorkflow";
const userPreference = "aiContentStudio.showStepIds";

export function createProjectWorkflowView(
  load: () => Promise<WorkflowState>,
): vscode.Disposable {
  const updates = new vscode.EventEmitter<void>();
  let items: vscode.TreeItem[] = [];
  let request = 0;
  let watcher: vscode.Disposable | undefined;

  const view = vscode.window.createTreeView(viewId, {
    treeDataProvider: {
      onDidChangeTreeData: updates.event,
      getChildren: () => items,
      getTreeItem: (item: vscode.TreeItem) => item,
    },
  });

  async function refresh() {
    const current = ++request;
    const state = await load();
    if (current !== request) return;
    view.description = state.kind === "unsupported" ? undefined : state.project;
    view.message = statusMessage(state);
    const showIds = vscode.workspace
      .getConfiguration()
      .get<boolean>(userPreference, false);
    items =
      state.kind === "ready"
        ? state.steps.map((step, index) => {
            const item = new vscode.TreeItem(`${index + 1}. ${step.name}`);
            item.id = step.id;
            item.description = showIds ? step.id : undefined;
            item.tooltip = step.id;
            return item;
          })
        : [];
    updates.fire();
  }

  function watchProject() {
    watcher?.dispose();
    watcher = undefined;
    const folders = vscode.workspace.workspaceFolders;
    if (folders?.length === 1 && folders[0].uri.scheme === "file") {
      const file = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folders[0], configPath),
      );
      watcher = vscode.Disposable.from(
        file,
        file.onDidCreate(refresh),
        file.onDidChange(refresh),
        file.onDidDelete(refresh),
      );
    }
    return refresh();
  }

  const subscriptions = vscode.Disposable.from(
    view,
    updates,
    vscode.workspace.onDidChangeWorkspaceFolders(watchProject),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(userPreference)) return refresh();
    }),
    vscode.commands.registerCommand(
      "ai-content-studio.refreshProjectWorkflow",
      refresh,
    ),
  );
  void watchProject();
  return new vscode.Disposable(() => {
    ++request;
    watcher?.dispose();
    subscriptions.dispose();
  });
}

function statusMessage(state: WorkflowState): string | undefined {
  switch (state.kind) {
    case "unsupported":
      switch (state.reason) {
        case "empty":
          return "Open a local folder to view the project workflow.";
        case "multiple":
          return "Open a single folder. Multi-root workspaces are unsupported.";
        case "non-local":
          return "Open a local file-system folder to view the project workflow.";
      }
      break;
    case "missing":
      return `Project settings not found. Create ${configPath} in this folder.`;
    case "unreadable":
      return `Could not read ${configPath}. Check that it is a readable file, then refresh.`;
    case "invalid":
      return `Invalid ${configPath}. ${state.detail}`;
    case "ready":
      return undefined;
  }
}
