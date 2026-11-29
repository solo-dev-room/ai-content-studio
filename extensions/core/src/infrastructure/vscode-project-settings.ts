import * as vscode from "vscode";
import {
  configPath,
  loadProjectWorkflow,
} from "../application/load-project-workflow";
import type { SettingsRead } from "../application/load-project-workflow";
import { parseProjectYaml } from "./parse-project-yaml";

const maxConfigSize = 256 * 1024;

async function readProjectSettings(folder: vscode.Uri): Promise<SettingsRead> {
  const uri = vscode.Uri.joinPath(folder, configPath);
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.size > maxConfigSize) {
      return { kind: "invalid", detail: "The file exceeds 256 KiB." };
    }
    const bytes = await vscode.workspace.fs.readFile(uri);
    if (bytes.length > maxConfigSize) {
      return { kind: "invalid", detail: "The file exceeds 256 KiB." };
    }
    return parseProjectYaml(bytes);
  } catch (error) {
    if (
      error instanceof vscode.FileSystemError &&
      error.code === "FileNotFound"
    ) {
      return { kind: "missing" };
    }
    return { kind: "unreadable" };
  }
}

export function readWorkspaceWorkflow() {
  const folders = vscode.workspace.workspaceFolders ?? [];
  return loadProjectWorkflow(
    folders.map(({ name, uri }) => ({ name, scheme: uri.scheme })),
    () => readProjectSettings(folders[0].uri),
  );
}
