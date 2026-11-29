import * as vscode from "vscode";
import { activate as createSmokeApi } from "./activate";
import { openSmokeView } from "./webview";

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.commands.registerCommand("ai-content-studio.openSmokeView", () =>
      openSmokeView(context.extensionUri),
    ),
  );
  return createSmokeApi();
}
