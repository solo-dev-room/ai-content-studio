const assert = require("node:assert/strict");
const path = require("node:path");
const vscode = require("vscode");

exports.run = async function run() {
  const mode = process.env.ACS_SMOKE_MODE;
  assert.ok(["core-only", "development", "packaged"].includes(mode));

  const core = vscode.extensions.getExtension(
    "solo-dev-room.ai-content-studio-core",
  );
  const probe = vscode.extensions.getExtension(
    "solo-dev-room.ai-content-studio-activation-probe",
  );
  assert.ok(core);
  assert.equal(core.isActive, false);
  if (mode === "core-only") {
    assert.equal(probe, undefined);
  } else {
    assert.ok(probe);
    if (mode === "packaged") {
      for (const extension of [core, probe]) {
        assert.equal(
          path.resolve(path.dirname(extension.extensionPath)),
          path.resolve(process.env.ACS_SMOKE_EXTENSIONS),
        );
      }
    }
    assert.equal((await probe.activate()).result, "ready");
    assert.equal(core.isActive, true);
  }

  await vscode.commands.executeCommand("ai-content-studio.openSmokeView");
  assert.equal(core.isActive, true);
  assert.equal(core.exports.ping(), "ready");
  await vscode.commands.executeCommand(
    "ai-content-studio.projectWorkflow.focus",
  );
  await vscode.commands.executeCommand(
    "ai-content-studio.refreshProjectWorkflow",
  );
  console.log(
    `AI Content Studio smoke passed: ${mode} (VS Code ${vscode.version})`,
  );
};
