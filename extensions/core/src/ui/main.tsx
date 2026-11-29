import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";

declare function acquireVsCodeApi(): { postMessage(message: string): void };

const vscode = acquireVsCodeApi();

function SmokeView() {
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    if (
      main.current &&
      parseFloat(getComputedStyle(main.current).paddingTop) > 0
    ) {
      vscode.postMessage("rendered");
    }
  }, []);

  return (
    <main ref={main} className="p-6">
      <h1 className="text-xl font-bold">AI Content Studio</h1>
      <p className="mt-2">Core Webview smoke test</p>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing Webview root");
createRoot(root).render(<SmokeView />);
