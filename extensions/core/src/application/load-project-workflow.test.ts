import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parseProjectYaml } from "../infrastructure/parse-project-yaml";
import { loadProjectWorkflow } from "./load-project-workflow";

const folder = { name: "Test project", scheme: "file" };
const sample = readFileSync(
  new URL("../../../../docs/examples/project.yml", import.meta.url),
  "utf8",
);
const readYaml = (text: string) => async () =>
  parseProjectYaml(Buffer.from(text));

describe("loadProjectWorkflow", () => {
  it.each([
    { folders: [], reason: "empty" },
    { folders: [folder, folder], reason: "multiple" },
    { folders: [{ ...folder, scheme: "vscode-remote" }], reason: "non-local" },
  ])(
    "rejects $reason without reading project settings",
    async ({ folders, reason }) => {
      const read = vi.fn();
      await expect(loadProjectWorkflow(folders, read)).resolves.toEqual({
        kind: "unsupported",
        reason,
      });
      expect(read).not.toHaveBeenCalled();
    },
  );

  it.each(["missing", "unreadable"] as const)(
    "reports %s settings separately",
    async (kind) => {
      await expect(
        loadProjectWorkflow([folder], async () => ({ kind })),
      ).resolves.toEqual({
        kind,
        project: folder.name,
      });
    },
  );

  it("retains the order and execution settings from the documented example", async () => {
    const result = await loadProjectWorkflow([folder], readYaml(sample));
    expect(result.kind).toBe("ready");
    if (result.kind !== "ready") throw new Error("Expected valid workflow");
    expect(result.steps.map((step) => step.id)).toEqual([
      "article-draft",
      "image-plan",
      "image-candidates",
    ]);
    expect(result.steps[0].execution).toEqual({
      kind: "skill",
      ai: "codex",
      skill: "article-production",
    });
    expect(result.steps[2].review).toBe("none");
  });

  it.each([
    ["malformed YAML", "steps: [", /YAML error/],
    ["duplicate YAML keys", "steps: []\nsteps: []", /YAML error/],
    ["empty project", "steps: []", /non-empty/],
    [
      "duplicate IDs",
      sample.replace("id: image-plan", "id: article-draft"),
      /unique/,
    ],
    [
      "missing skill",
      sample.replace("skill: article-production", "skill: ''"),
      /execution.skill/,
    ],
    [
      "invalid completion",
      sample.replace("succeeded, result-verified", "succeeded"),
      /result-verified/,
    ],
    [
      "user settings mixed in",
      sample + "\nshowStepIds: true",
      /Project allows only: steps/,
    ],
    ["YAML alias", "steps: &steps [*steps]", /without aliases/],
  ])("reports %s as invalid", async (_case, text, detail) => {
    await expect(
      loadProjectWorkflow([folder], readYaml(text)),
    ).resolves.toMatchObject({
      kind: "invalid",
      project: folder.name,
      detail: expect.stringMatching(detail),
    });
  });
});
