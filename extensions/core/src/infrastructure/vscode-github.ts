import * as vscode from "vscode";
import { ProductionIssuesError } from "../application/production-issues";
import { readGitHubRepository } from "./git-repository";

const scopes = ["repo"];

export async function readGitHubAccessToken() {
  const session = await vscode.authentication.getSession("github", scopes, {
    silent: true,
  });
  return session?.accessToken;
}

export async function connectGitHub() {
  await vscode.authentication.getSession("github", scopes, {
    createIfNone: true,
  });
}

export function resolveWorkspaceRepository() {
  const folders = vscode.workspace.workspaceFolders;
  if (folders?.length !== 1 || folders[0].uri.scheme !== "file") {
    throw new ProductionIssuesError("unsupported-workspace");
  }
  if (!vscode.workspace.isTrusted) {
    throw new ProductionIssuesError("untrusted-workspace");
  }
  return readGitHubRepository(folders[0].uri.fsPath);
}
