import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  realpath,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWorkflowRuns } from "../application/workflow-runs";
import type { RunScope, WorkflowRuns } from "../application/workflow-runs";
import { stepConfig } from "../domain/workflow-run";
import type { WorkflowStep } from "../domain/project-workflow";
import {
  isCliAlive,
  isHostAlive,
  missingWorkspaceArtifacts,
  runAiCli,
} from "./ai-cli-process";
import { makeWorkflowRunStore } from "./workflow-run-store";

const fixture = fileURLToPath(
  new URL("../../../../tests/fixtures/workflow-cli.mjs", import.meta.url),
);
const first: WorkflowStep = {
  id: "draft",
  name: "Draft",
  execution: { kind: "skill", ai: "local-test", skill: "article-production" },
  review: "none",
  completion: ["succeeded", "result-verified"],
  artifacts: ["out/draft.md"],
};
const followup: WorkflowStep = {
  ...first,
  id: "image-plan",
  name: "Image plan",
};
const scope: RunScope = {
  issueKey: "studio/project#7",
  issueUrl: "https://github.com/studio/project/issues/7",
  steps: [first, followup],
};
const instructions = {
  title: "Title",
  body: "Body",
  comments: [{ author: "editor", body: "Prioritize examples" }],
};
const profile = (mode: string) => ({
  command: process.execPath,
  args: [fixture, mode],
});

let base: string;
let workspace: string;
let storage: string;
let controllers: WorkflowRuns[];

function makeRuns() {
  const runs = makeWorkflowRuns({
    store: makeWorkflowRunStore(storage, workspace),
    hostPid: process.pid,
    isHostAlive,
    isCliAlive,
    launch: (request) => runAiCli(workspace, request),
    missingArtifacts: (paths) => missingWorkspaceArtifacts(workspace, paths),
  });
  controllers.push(runs);
  return runs;
}

function start(runs: WorkflowRuns, mode: string) {
  return runs.start(
    scope,
    first.id,
    stepConfig(first),
    profile(mode),
    instructions,
    'Extra "quoted" text',
  );
}

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "acs-run-")));
  workspace = join(base, "project");
  storage = join(base, "storage");
  await mkdir(workspace);
  controllers = [];
});

afterEach(async () => {
  await Promise.all(controllers.map((runs) => runs.shutdown()));
  await rm(base, { recursive: true, force: true });
});

describe("workflow execution through the local store and subprocess", () => {
  it("passes the issue ID, SKILL, comments and instructions on stdin; completion is explicit", async () => {
    const runs = makeRuns();
    const id = await start(runs, "success");
    await expect
      .poll(async () => (await runs.snapshot(scope)).latest?.status)
      .toBe("succeeded");
    const before = await runs.snapshot(scope);
    expect(before.step?.id).toBe(first.id);
    expect(before.latest?.completedAt).toBeUndefined();
    const log = await readFile(runs.logPath(id), "utf8");
    const payload = JSON.parse(log.split("\n")[1]);
    expect(payload).toMatchObject({
      cwd: workspace,
      targetId: scope.issueKey,
      skill: "article-production",
      issueBody: "Body",
      comments: instructions.comments,
      additionalInstructions: 'Extra "quoted" text',
      expectedArtifacts: first.artifacts,
    });
    expect(log).toContain("Fixture CLI: success");
    await runs.complete(scope, first.id, id);

    const restored = await makeRuns().snapshot(scope);
    expect(restored.step?.id).toBe(followup.id);
    expect(restored.history[0]).toMatchObject({
      id,
      status: "succeeded",
      completedAt: expect.any(String),
    });
  });

  it("rejects result verification when a required artifact is missing", async () => {
    const runs = makeRuns();
    const id = await start(runs, "no-artifact");
    await expect
      .poll(async () => (await runs.snapshot(scope)).latest?.status)
      .toBe("succeeded");
    await expect(runs.complete(scope, first.id, id)).rejects.toThrow(
      "Required artifacts missing",
    );
    expect((await runs.snapshot(scope)).step?.id).toBe(first.id);
  });

  it("persists a missing executable as a failed attempt", async () => {
    const runs = makeRuns();
    await runs.start(
      scope,
      first.id,
      stepConfig(first),
      { command: join(workspace, "missing-cli"), args: [] },
      instructions,
      "",
    );
    await expect
      .poll(async () => (await runs.snapshot(scope)).latest)
      .toMatchObject({
        status: "failed",
        error: "CLI executable was not found on PATH.",
      });
  });

  it("normal shutdown cancels a running CLI and a new controller restores the outcome", async () => {
    const runs = makeRuns();
    const id = await start(runs, "wait");
    await expect
      .poll(() => readFile(runs.logPath(id), "utf8").catch(() => ""))
      .toContain("Fixture CLI: wait");
    await runs.shutdown();
    const reopened = await makeRuns().snapshot(scope);
    expect(reopened.latest).toMatchObject({ id, status: "cancelled" });
    expect(reopened.busy).toBe(false);
  });

  it("blocks a second host and retains cancelled and failed attempts across reruns", async () => {
    const runs = makeRuns();
    const other = makeRuns();
    const id = await start(runs, "wait");
    await expect
      .poll(async () => readFile(runs.logPath(id), "utf8").catch(() => ""))
      .toContain("Fixture CLI: wait");
    await expect(start(other, "success")).rejects.toThrow(
      "already owns this project",
    );
    await runs.cancel(id);
    expect((await other.snapshot(scope)).latest?.status).toBe("cancelled");
    await start(other, "fail");
    await expect
      .poll(async () => (await other.snapshot(scope)).latest?.status)
      .toBe("failed");
    const state = await makeRuns().snapshot(scope);
    expect(state.latest).toMatchObject({ status: "failed", exitCode: 7 });
    expect(state.history.map((run) => run.status)).toEqual([
      "failed",
      "cancelled",
    ]);
    expect(state.step?.id).toBe(first.id);
  }, 10_000);

  it("marks a lost host interrupted and requires explicit recovery before retry", async () => {
    const store = makeWorkflowRunStore(storage, workspace);
    const lease = { id: randomUUID(), hostPid: 123_456 };
    await store.acquire(lease);
    await store.saveRuns([
      {
        id: lease.id,
        issueKey: scope.issueKey,
        stepId: first.id,
        stepConfig: stepConfig(first),
        status: "running",
        startedAt: "2026-11-29T00:00:00Z",
      },
    ]);
    const runs = makeWorkflowRuns({
      store,
      hostPid: process.pid,
      isHostAlive: () => false,
      isCliAlive: () => false,
      launch: (request) => runAiCli(workspace, request),
      missingArtifacts: (paths) => missingWorkspaceArtifacts(workspace, paths),
    });
    controllers.push(runs);
    const restored = await runs.snapshot(scope);
    expect(restored.latest?.status).toBe("interrupted");
    expect(restored.busy).toBe(true);
    await expect(start(runs, "success")).rejects.toThrow(
      "already owns this project",
    );
    await runs.recover(lease);
    expect(await store.readLease()).toBeUndefined();
    expect((await store.readRuns())[0].status).toBe("interrupted");
  });

  it("does not complete a human review step even when the CLI succeeds", async () => {
    const step: WorkflowStep = {
      ...first,
      review: "human",
      completion: ["approved"],
    };
    const context = { ...scope, steps: [step] };
    const runs = makeRuns();
    const id = await runs.start(
      context,
      step.id,
      stepConfig(step),
      profile("success"),
      instructions,
      "",
    );
    await expect
      .poll(async () => (await runs.snapshot(context)).latest?.status)
      .toBe("succeeded");
    await expect(runs.complete(context, step.id, id)).rejects.toThrow(
      "cannot be verified",
    );
  });

  it.skipIf(process.platform === "win32")(
    "rejects a symbolic link to an artifact outside the workspace",
    async () => {
      await symlink(fixture, join(workspace, "outside.mjs"));
      expect(
        await missingWorkspaceArtifacts(workspace, ["outside.mjs"]),
      ).toEqual(["outside.mjs"]);
    },
  );
});
