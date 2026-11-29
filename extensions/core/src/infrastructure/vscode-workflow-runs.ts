import { realpath } from "node:fs/promises";
import * as vscode from "vscode";
import { makeWorkflowRuns } from "../application/workflow-runs";
import type { CliProfile, WorkflowRuns } from "../application/workflow-runs";
import type { ProjectRepository } from "../domain/production-issue";
import {
  isCliAlive,
  isHostAlive,
  missingWorkspaceArtifacts,
  runAiCli,
} from "./ai-cli-process";
import { resolveWorkspaceRepository } from "./vscode-github";
import { readWorkspaceWorkflow } from "./vscode-project-settings";
import { makeWorkflowRunStore } from "./workflow-run-store";

export function cliProfile(alias: string): CliProfile {
  const profiles = vscode.workspace
    .getConfiguration("aiContentStudio")
    .inspect<Record<string, unknown>>("cliProfiles")?.globalValue;
  const value = profiles && Object.hasOwn(profiles, alias) && profiles[alias];
  if (value && typeof value === "object") {
    const { command, args } = value as Partial<CliProfile>;
    if (
      typeof command === "string" &&
      command.trim() &&
      !command.includes("\0") &&
      Array.isArray(args) &&
      args.every((arg) => typeof arg === "string" && !arg.includes("\0"))
    ) {
      return { command: command.trim(), args };
    }
  }
  throw new Error(
    `Configure the CLI profile "${alias}" in VS Code User Settings (aiContentStudio.cliProfiles).`,
  );
}

export function makeWorkspaceRuns(storage: vscode.Uri) {
  const instances = new Map<string, WorkflowRuns>();
  let closing = false;
  async function forIssue(repository: ProjectRepository, number: number) {
    const uri = vscode.workspace.workspaceFolders?.[0]?.uri;
    const resolved = await resolveWorkspaceRepository();
    if (
      !uri ||
      resolved.owner.toLowerCase() !== repository.owner.toLowerCase() ||
      resolved.name.toLowerCase() !== repository.name.toLowerCase()
    ) {
      throw new Error("The open project no longer matches this issue.");
    }
    if (!Number.isSafeInteger(number) || number < 1)
      throw new Error("Invalid issue number.");

    const [root, workflow] = await Promise.all([
      realpath(uri.fsPath),
      readWorkspaceWorkflow(),
    ]);
    if (
      vscode.workspace.workspaceFolders?.length !== 1 ||
      vscode.workspace.workspaceFolders[0].uri.toString() !== uri.toString()
    ) {
      throw new Error(
        "The project folder changed. Open the issue actions again.",
      );
    }
    let runs = instances.get(root);
    if (closing)
      throw new Error("VS Code is shutting down the workflow runner.");
    if (!runs) {
      runs = makeWorkflowRuns({
        store: makeWorkflowRunStore(storage.fsPath, root),
        hostPid: process.pid,
        isHostAlive,
        isCliAlive,
        launch: (request) => runAiCli(root, request),
        missingArtifacts: (paths) => missingWorkspaceArtifacts(root, paths),
      });
      instances.set(root, runs);
    }
    const repositoryName = `${resolved.owner}/${resolved.name}`;
    return {
      runs,
      scope: {
        issueKey: `${repositoryName.toLowerCase()}#${number}`,
        issueUrl: `https://github.com/${repositoryName}/issues/${number}`,
        steps: workflow.kind === "ready" ? workflow.steps : [],
      },
      workflowReady: workflow.kind === "ready",
    };
  }

  return {
    forIssue,
    async shutdown() {
      closing = true;
      await Promise.all([...instances.values()].map((runs) => runs.shutdown()));
    },
  };
}

export type WorkspaceRuns = ReturnType<typeof makeWorkspaceRuns>;
