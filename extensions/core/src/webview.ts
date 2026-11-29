import * as vscode from "vscode";

export function openSmokeView(extensionUri: vscode.Uri): Promise<void> {
  const dist = vscode.Uri.joinPath(extensionUri, "dist");
  const panel = vscode.window.createWebviewPanel(
    "ai-content-studio.smoke",
    "AI Content Studio",
    vscode.ViewColumn.One,
    { enableScripts: true, localResourceRoots: [dist] },
  );
  const { webview } = panel;
  const script = webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.js"));
  const style = webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.css"));

  const ready = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => finish(new Error("Smoke view did not render")),
      15_000,
    );
    const message = webview.onDidReceiveMessage((event: unknown) => {
      if (event === "rendered") finish();
    });
    const disposal = panel.onDidDispose(() =>
      finish(new Error("Smoke view was closed")),
    );
    function finish(error?: Error) {
      clearTimeout(timeout);
      message.dispose();
      disposal.dispose();
      if (error) reject(error);
      else resolve();
    }
  });

  webview.html = `<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src ${webview.cspSource};">
        <link rel="stylesheet" href="${style}">
        <title>AI Content Studio</title>
      </head>
      <body>
        <div id="root"></div>
        <script defer src="${script}"></script>
      </body>
    </html>`;

  return ready;
}
