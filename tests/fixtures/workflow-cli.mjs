import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
const payload = JSON.parse(prompt.split("\n").slice(2).join("\n"));
const mode = process.argv[2] ?? "success";
console.log(JSON.stringify({ cwd: process.cwd(), ...payload }));
console.error(`Fixture CLI: ${mode}`);

if (mode === "fail") {
  process.exitCode = 7;
} else if (mode === "wait" || mode === "ignore-stop") {
  if (mode === "ignore-stop") process.on("SIGTERM", () => {});
  setInterval(() => console.log("Fixture is still running"), 1_000);
} else if (mode === "success" || mode === "revision") {
  const content =
    mode === "revision"
      ? `Fixture revision: ${payload.additionalInstructions}\n`
      : "Fixture output\n";
  for (const file of payload.expectedArtifacts) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content, "utf8");
  }
}
