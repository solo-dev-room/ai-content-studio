import * as vscode from "vscode";
import { coreExtensionId, smokeStatus } from "@ai-content-studio/extension-api";
import type { CoreSmokeApi } from "@ai-content-studio/extension-api";

export async function activate() {
  const core = vscode.extensions.getExtension<CoreSmokeApi>(coreExtensionId);
  if (!core)
    throw new Error(
      "AI Content Studio Core is required for the activation probe",
    );

  const api = await core.activate();
  const result = api.ping();
  if (result !== smokeStatus) throw new Error("Unexpected Core smoke response");
  return { result };
}
