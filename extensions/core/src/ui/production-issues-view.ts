import * as vscode from "vscode";
import { ProductionIssuesError } from "../application/production-issues";
import type {
  IssueErrorCode,
  ProductionIssues,
} from "../application/production-issues";
import type {
  ProductionIssue,
  ProjectRepository,
} from "../domain/production-issue";

const viewId = "ai-content-studio.productionIssues";
const refreshCommand = "ai-content-studio.refreshProductionIssues";
const connectCommand = "ai-content-studio.connectGitHub";
const openCommand = "ai-content-studio.openProductionIssue";
const moreCommand = "ai-content-studio.loadMoreProductionIssues";
const detailScheme = "ai-content-studio-issue";

const messages: Record<IssueErrorCode, string> = {
  "unsupported-workspace":
    "Open a single local Git repository to browse production issues.",
  "untrusted-workspace":
    "GitHub issues are available only in a trusted workspace.",
  "not-repository-root": "Open the root folder of a readable Git repository.",
  "git-unavailable":
    "Could not read Git settings. Check Git is installed and accessible, then refresh.",
  "unsupported-remote":
    "Set a single github.com remote named origin for this repository, then refresh.",
  "sign-in":
    "GitHub sign-in is required. Run AI Content Studio: Connect to GitHub, then refresh.",
  forbidden:
    "GitHub denied access. Check your account's repository permissions.",
  "not-found":
    "GitHub could not find the repository or issue. Check the remote and account permissions.",
  "rate-limited": "GitHub's request limit was reached. Wait and refresh.",
  network:
    "Could not reach GitHub or complete the request. Check your connection and refresh.",
  "unexpected-response":
    "GitHub returned an unexpected response. Try refreshing.",
};

function errorMessage(error: unknown) {
  return error instanceof ProductionIssuesError
    ? messages[error.code]
    : "Could not load GitHub issues. Try refreshing.";
}

export function createProductionIssuesView(
  service: ProductionIssues,
  connect: () => Promise<void>,
): vscode.Disposable {
  const changes = new vscode.EventEmitter<void>();
  const detailsChanged = new vscode.EventEmitter<vscode.Uri>();
  let repository: ProjectRepository | undefined;
  let issues: ProductionIssue[] = [];
  let nextPage: number | undefined;
  let pending: AbortController | undefined;
  let needsLoad = true;

  const view = vscode.window.createTreeView(viewId, {
    treeDataProvider: {
      onDidChangeTreeData: changes.event,
      getChildren: () => {
        if (!repository) return [];
        const items: vscode.TreeItem[] = issues.map((issue) => {
          const item = new vscode.TreeItem(`#${issue.number} ${issue.title}`);
          item.id = `${repository?.owner}/${repository?.name}#${issue.number}`;
          item.description = issue.state;
          item.contextValue = "acsProductionIssue";
          item.command = {
            command: openCommand,
            title: "Open Issue",
            arguments: [repository, issue.number],
          };
          return Object.assign(item, { repository, issue });
        });
        if (nextPage !== undefined) {
          const more = new vscode.TreeItem("Load more issues");
          more.command = { command: moreCommand, title: "Load More Issues" };
          items.push(more);
        }
        return items;
      },
      getTreeItem: (item: vscode.TreeItem) => item,
    },
  });

  async function load(page: number) {
    needsLoad = false;
    pending?.abort();
    const operation = new AbortController();
    pending = operation;
    view.message = "Loading GitHub issues…";
    try {
      const result = await service.list(page, operation.signal);
      if (operation.signal.aborted) return;
      if (
        page > 1 &&
        (repository?.owner !== result.repository.owner ||
          repository?.name !== result.repository.name)
      ) {
        await reload();
        return;
      }
      repository = result.repository;
      const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
      for (const issue of result.issues) byNumber.set(issue.number, issue);
      issues = [...byNumber.values()];
      nextPage = result.hasNext ? page + 1 : undefined;
      view.description = `${repository.owner}/${repository.name}`;
      view.message =
        issues.length || nextPage
          ? undefined
          : "This repository has no issues.";
    } catch (error) {
      if (operation.signal.aborted) return;
      view.message = errorMessage(error);
    } finally {
      if (pending === operation) {
        pending = undefined;
        changes.fire();
      }
    }
  }

  function invalidate() {
    pending?.abort();
    pending = undefined;
    repository = undefined;
    issues = [];
    nextPage = undefined;
    needsLoad = true;
    view.description = undefined;
    view.message = undefined;
    changes.fire();
  }

  function reload() {
    invalidate();
    return load(1);
  }

  function workspaceChanged() {
    invalidate();
    if (view.visible) return load(1);
  }

  const subscriptions = vscode.Disposable.from(
    view,
    changes,
    detailsChanged,
    view.onDidChangeVisibility(({ visible }) => {
      if (visible && needsLoad) return load(1);
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(workspaceChanged),
    vscode.workspace.onDidGrantWorkspaceTrust(workspaceChanged),
    vscode.authentication.onDidChangeSessions(({ provider }) => {
      if (provider.id === "github") return workspaceChanged();
    }),
    vscode.commands.registerCommand(refreshCommand, reload),
    vscode.commands.registerCommand(connectCommand, async () => {
      try {
        await connect();
      } catch {
        void vscode.window.showWarningMessage(
          "GitHub sign-in did not complete.",
        );
        return;
      }
      await reload();
    }),
    vscode.commands.registerCommand(moreCommand, () => {
      if (nextPage !== undefined && !pending) return load(nextPage);
    }),
    vscode.commands.registerCommand(
      openCommand,
      async (repo: ProjectRepository, number: number) => {
        const uri = vscode.Uri.from({
          scheme: detailScheme,
          path: `/${repo.owner}/${repo.name}/Issue-${number}.txt`,
        });
        if (
          vscode.workspace.textDocuments.some(
            (doc) => doc.uri.toString() === uri.toString(),
          )
        ) {
          detailsChanged.fire(uri);
        }
        const document = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(document, { preview: true });
      },
    ),
    vscode.workspace.registerTextDocumentContentProvider(detailScheme, {
      onDidChange: detailsChanged.event,
      async provideTextDocumentContent(uri, cancellation) {
        const parts =
          /^\/([a-z0-9-]+)\/([a-z0-9_.-]+)\/Issue-([1-9][0-9]*)\.txt$/i.exec(
            uri.path,
          );
        const number = Number(parts?.[3]);
        if (!parts || !Number.isSafeInteger(number))
          return "Invalid issue reference.";
        const controller = new AbortController();
        const disposable = cancellation.onCancellationRequested(() =>
          controller.abort(),
        );
        if (cancellation.isCancellationRequested) controller.abort();
        try {
          const detail = await service.details(
            { owner: parts[1], name: parts[2] },
            number,
            controller.signal,
          );
          return [
            `#${detail.number} ${detail.title} (${detail.state})`,
            `https://github.com/${parts[1]}/${parts[2]}/issues/${detail.number}`,
            `Author: ${detail.author}`,
            `Updated: ${detail.updatedAt}`,
            "",
            "Issue description",
            detail.body || "(No description)",
            "",
            "Comments",
            ...(detail.comments.length
              ? detail.comments.flatMap((comment) => [
                  "",
                  `Author: ${comment.author}`,
                  `Updated: ${comment.updatedAt}`,
                  comment.body,
                ])
              : ["(No comments)"]),
          ].join("\n");
        } catch (error) {
          if (controller.signal.aborted) return;
          return errorMessage(error);
        } finally {
          disposable.dispose();
        }
      },
    }),
  );
  if (view.visible) void load(1);
  return new vscode.Disposable(() => {
    pending?.abort();
    subscriptions.dispose();
  });
}
