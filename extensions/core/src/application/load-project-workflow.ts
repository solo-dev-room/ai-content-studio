import {
  InvalidWorkflow,
  validateProjectWorkflow,
} from "../domain/project-workflow";
import type { ProjectWorkflow } from "../domain/project-workflow";

export const configPath = ".ai-workflow/project.yml";

export interface ProjectFolder {
  name: string;
  scheme: string;
}

export type SettingsRead =
  | { kind: "parsed"; value: unknown }
  | { kind: "missing" }
  | { kind: "invalid"; detail: string }
  | { kind: "unreadable" };

export type WorkflowState =
  | { kind: "unsupported"; reason: "empty" | "multiple" | "non-local" }
  | { kind: "missing" | "unreadable"; project: string }
  | { kind: "invalid"; project: string; detail: string }
  | { kind: "ready"; project: string; steps: ProjectWorkflow };

export async function loadProjectWorkflow(
  folders: readonly ProjectFolder[],
  read: () => Promise<SettingsRead>,
): Promise<WorkflowState> {
  if (!folders.length) return { kind: "unsupported", reason: "empty" };
  if (folders.length > 1) return { kind: "unsupported", reason: "multiple" };
  if (folders[0].scheme !== "file")
    return { kind: "unsupported", reason: "non-local" };

  const project = folders[0].name;
  const settings = await read();
  if (settings.kind === "missing" || settings.kind === "unreadable") {
    return { kind: settings.kind, project };
  }
  if (settings.kind === "invalid") return { ...settings, project };
  try {
    return {
      kind: "ready",
      project,
      steps: validateProjectWorkflow(settings.value),
    };
  } catch (error) {
    if (!(error instanceof InvalidWorkflow)) throw error;
    return { kind: "invalid", project, detail: error.message };
  }
}
