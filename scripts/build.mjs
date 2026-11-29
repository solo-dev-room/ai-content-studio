import { build } from "esbuild";

const hostEntries = ["core", "activation-probe"];
await Promise.all([
  ...hostEntries.map((extension) =>
    build({
      entryPoints: [`extensions/${extension}/src/extension.ts`],
      outfile: `extensions/${extension}/dist/extension.cjs`,
      bundle: true,
      platform: "node",
      target: "node22",
      external: ["vscode"],
      sourcemap: true,
    }),
  ),
  build({
    entryPoints: ["extensions/core/src/ui/main.tsx"],
    outfile: "extensions/core/dist/webview.js",
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  }),
]);
