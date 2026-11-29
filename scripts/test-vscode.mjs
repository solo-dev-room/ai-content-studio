import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  downloadAndUnzipVSCode,
  resolveCliPathFromVSCodeExecutablePath,
  runTests,
} from "@vscode/test-electron";

// A VS Code terminal can inherit flags that redirect or bypass the GUI launch.
delete process.env.ELECTRON_RUN_AS_NODE;
delete process.env.VSCODE_IPC_HOOK_CLI;

const version = "1.110.0";
const vscodeExecutablePath =
  process.env.VSCODE_EXECUTABLE_PATH ?? (await downloadAndUnzipVSCode(version));
const cli = resolveCliPathFromVSCodeExecutablePath(vscodeExecutablePath);
// Keep VS Code's IPC socket path within the macOS length limit.
const temp = await mkdtemp(join(tmpdir(), "acs-"));
const core = resolve("extensions/core");
const probe = resolve("extensions/activation-probe");
const packaged = resolve("tests/vscode/driver");
try {
  for (const [mode, developmentPaths] of [
    ["core-only", [core]],
    ["development", [core, probe]],
    ["packaged", [packaged]],
  ]) {
    const root = join(temp, mode);
    const userData = join(root, "u");
    const extensions = join(root, "e");
    const workspace = join(root, "project");
    await mkdir(extensions, { recursive: true });
    await mkdir(join(workspace, ".ai-workflow"), { recursive: true });
    await cp(
      "docs/examples/project.yml",
      join(workspace, ".ai-workflow/project.yml"),
    );
    const isolated = [
      "--user-data-dir",
      userData,
      "--extensions-dir",
      extensions,
    ];

    if (mode === "packaged") {
      for (const name of ["core", "activation-probe"]) {
        execFileSync(
          cli,
          [
            ...isolated,
            "--install-extension",
            resolve(`artifacts/${name}.vsix`),
          ],
          {
            stdio: "inherit",
          },
        );
      }
    }

    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath: developmentPaths,
      extensionTestsPath: resolve("tests/vscode/smoke.cjs"),
      extensionTestsEnv: {
        ACS_SMOKE_MODE: mode,
        ACS_SMOKE_EXTENSIONS: extensions,
      },
      launchArgs: [
        workspace,
        ...isolated,
        "--skip-welcome",
        "--skip-release-notes",
        "--disable-telemetry",
      ],
    });
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
