import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  realpath,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWorkflowRuns } from "../application/workflow-runs";
import type { RunScope, WorkflowRuns } from "../application/workflow-runs";
import type { ReviewState, RevisionContext } from "../domain/workflow-review";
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
  contextAccess: "external-sandbox" as const,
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
    const payload = JSON.parse(
      log.split("\n").find((line) => line.startsWith("{")) ?? "",
    );
    expect(payload).toMatchObject({
      cwd: workspace,
      targetId: scope.issueKey,
      skill: "article-production",
      githubContext: instructions,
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
      {
        command: join(workspace, "missing-cli"),
        args: [],
        contextAccess: "external-sandbox",
      },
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

  it("requires a permission boundary for GitHub text, and omits text when nothing is selected", async () => {
    const runs = makeRuns();
    const custom = { command: process.execPath, args: [fixture, "success"] };
    await expect(
      runs.start(scope, first.id, stepConfig(first), custom, instructions, ""),
    ).rejects.toThrow("permission boundary");
    const id = await runs.start(
      scope,
      first.id,
      stepConfig(first),
      custom,
      { comments: [] },
      "",
    );
    await expect
      .poll(async () => (await runs.snapshot(scope)).latest?.status)
      .toBe("succeeded");
    const log = await readFile(runs.logPath(id), "utf8");
    expect(log).not.toContain("Prioritize examples");
    expect(
      JSON.parse(log.split("\n").find((line) => line.startsWith("{")) ?? "")
        .githubContext,
    ).toEqual({ comments: [] });
    await expect
      .poll(async () => (await runs.snapshot(scope)).busy)
      .toBe(false);
    await runs.deleteLog(scope, id);
    await expect(readFile(runs.logPath(id))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await runs.snapshot(scope)).latest?.id).toBe(id);
  });

  it("keeps CLI success, human approval, finalization and step completion separate across restart", async () => {
    const article: WorkflowStep = {
      ...first,
      review: "human",
      completion: ["succeeded", "approved", "artifact-confirmed"],
    };
    const imagePlan: WorkflowStep = { ...article, id: "image-plan" };
    const context = { ...scope, steps: [article, imagePlan] };
    const reference = { provider: "test-review", target: "article-42" };
    let remote: ReviewState = {
      reference,
      revision: "draft-v1",
      phase: "draft",
      approved: false,
      changesRequested: false,
    };
    const read = async () => remote;
    const runs = makeRuns();
    const expectAttempt = async (status: string) => {
      await expect
        .poll(async () => {
          const state = await runs.snapshot(context);
          return state.busy ? "busy" : state.latest?.status;
        })
        .toBe(status);
    };
    await runs.start(
      context,
      article.id,
      stepConfig(article),
      profile("success"),
      instructions,
      "",
    );
    await expectAttempt("succeeded");
    await runs.linkReview(context, article, reference, read);
    await expect(
      runs.linkReview(
        { ...context, issueKey: "studio/project#8" },
        article,
        reference,
        read,
      ),
    ).rejects.toThrow("already linked");
    await expect(
      runs.reviewAction(context, article, remote, read, "complete"),
    ).rejects.toThrow("open for review");

    remote = { ...remote, phase: "open", changesRequested: true };
    const revision: RevisionContext = {
      review: remote,
      comments: [
        {
          author: "editor",
          body: "Tighten the opening",
          location: "article.md:4",
        },
      ],
    };
    await expect(
      runs.start(
        context,
        article.id,
        stepConfig(article),
        { ...profile("success"), contextAccess: undefined },
        { comments: [] },
        "",
        { context: revision, read },
      ),
    ).rejects.toThrow("permission boundary");

    await runs.start(
      context,
      article.id,
      stepConfig(article),
      profile("fail"),
      { comments: [] },
      "",
      { context: revision, read },
    );
    await expectAttempt("failed");
    const newer = {
      ...remote,
      revision: "draft-v2",
      approved: true,
      changesRequested: false,
    };
    remote = newer;
    await expect(
      runs.reviewAction(context, article, remote, read, "complete"),
    ).rejects.toThrow("CLI attempt must succeed");

    const id = await runs.start(
      context,
      article.id,
      stepConfig(article),
      profile("success"),
      { comments: [] },
      "Keep the title",
      { context: { ...revision, review: remote }, read },
    );
    await expectAttempt("succeeded");
    const log = await readFile(runs.logPath(id), "utf8");
    expect(log).toContain("Tighten the opening");
    expect(log).toContain("article.md:4");
    expect(log).toContain("Keep the title");
    await expect(
      runs.reviewAction(context, article, remote, read, "complete"),
    ).rejects.toThrow("Publish a new revision");

    const stale = remote;
    remote = { ...remote, revision: "draft-v3", approved: false };
    await expect(
      runs.reviewAction(context, article, stale, read, "complete"),
    ).rejects.toThrow("target changed");
    await expect(
      runs.reviewAction(context, article, remote, read, "complete"),
    ).rejects.toThrow("needs human approval");

    remote = { ...remote, approved: true };
    await expect(
      runs.reviewAction(context, article, remote, read, "complete"),
    ).rejects.toThrow("Finalize");
    await expect(
      runs.reviewAction(
        context,
        article,
        remote,
        read,
        "finalize",
        async () => {
          throw new Error("PR merge rejected");
        },
      ),
    ).rejects.toThrow("merge rejected");
    expect((await runs.snapshot(context)).step?.id).toBe(article.id);

    // An operator merged on the provider directly. Only an explicit check advances the workflow.
    remote = { ...remote, phase: "finalized", finalVersion: "published-v3" };
    const reopened = makeRuns();
    expect((await reopened.snapshot(context)).step?.id).toBe(article.id);
    await reopened.reviewAction(context, article, remote, read, "complete");
    const restored = await makeRuns().snapshot(context);
    expect(restored.step?.id).toBe(imagePlan.id);
    expect(restored.latest).toBeUndefined();
    expect(restored.reviews[0].completion).toMatchObject({
      revision: "draft-v3",
      finalVersion: "published-v3",
    });
  });

  it("distinguishes approval-only completion from an external merge without approval", async () => {
    const article: WorkflowStep = {
      ...first,
      review: "human",
      completion: ["approved"],
    };
    const context = { ...scope, steps: [article, followup] };
    const reference = { provider: "test-review", target: "article-42" };
    let remote: ReviewState = {
      reference,
      revision: "v1",
      phase: "open",
      approved: false,
      changesRequested: false,
    };
    const read = async () => remote;
    const runs = makeRuns();
    await runs.linkReview(context, article, reference, read);
    remote = { ...remote, phase: "finalized", finalVersion: "published" };
    await expect(
      runs.reviewAction(context, article, remote, read, "complete"),
    ).rejects.toThrow("needs human approval");
    expect((await runs.snapshot(context)).step?.id).toBe(article.id);

    const otherScope = { ...context, issueKey: "studio/project#8" };
    const other = { provider: "test-review", target: "article-43" };
    remote = {
      reference: other,
      revision: "v2",
      phase: "open",
      approved: true,
      changesRequested: false,
    };
    await runs.linkReview(otherScope, article, other, read);
    await runs.reviewAction(otherScope, article, remote, read, "complete");
    expect((await runs.snapshot(otherScope)).step?.id).toBe(followup.id);
  });

  it.skipIf(process.platform === "win32")(
    "times out, confirms process stop, and releases the reservation",
    async () => {
      const runs = makeRuns();
      await runs.start(
        scope,
        first.id,
        stepConfig(first),
        { ...profile("ignore-stop"), timeoutMs: 750 },
        instructions,
        "",
      );
      await expect
        .poll(
          async () => {
            const { latest, busy } = await runs.snapshot(scope);
            return { status: latest?.status, busy };
          },
          { timeout: 5_000 },
        )
        .toEqual({ status: "timed-out", busy: false });
      await start(runs, "success");
    },
  );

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

  it("drops logs outside the retained set and oversized legacy logs", async () => {
    const store = makeWorkflowRunStore(storage, workspace);
    const lease = { id: randomUUID(), hostPid: process.pid };
    const keep = randomUUID();
    const oversized = randomUUID();
    const old = randomUUID();
    await store.acquire(lease);
    await writeFile(store.logPath(keep), "kept");
    await writeFile(store.logPath(old), "old");
    await writeFile(store.logPath(oversized), Buffer.alloc(1024 * 1024 + 1));
    await store.pruneLogs([keep, oversized]);
    await expect(readFile(store.logPath(keep), "utf8")).resolves.toBe("kept");
    await expect(readFile(store.logPath(old))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(store.logPath(oversized))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await store.release(lease);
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

  it.each(["cancelled", "timed-out"] as const)(
    "allows a retry after confirming a %s CLI stopped while the original host stays alive",
    async (status) => {
      const store = makeWorkflowRunStore(storage, workspace);
      let finishStop!: () => void;
      const stopping = new Promise<void>((resolve) => {
        finishStop = resolve;
      });
      let cliAlive = true;
      let launches = 0;
      const deps: Parameters<typeof makeWorkflowRuns>[0] = {
        store,
        hostPid: process.pid,
        isHostAlive: () => true,
        isCliAlive: () => cliAlive,
        launch: async (request) => {
          if (++launches > 1) return { status: "succeeded", exitCode: 0 };
          await request.onStart(1234);
          await stopping;
          return { status, processMayStillBeRunning: true };
        },
        missingArtifacts: async () => [],
      };
      const runs = makeWorkflowRuns(deps);
      const other = makeWorkflowRuns({ ...deps, hostPid: process.pid + 1 });
      controllers.push(runs, other);
      try {
        const id = await start(runs, "wait");
        await expect
          .poll(async () => (await store.readLease())?.childPid)
          .toBe(1234);
        const lease = { id, hostPid: process.pid, childPid: 1234 };
        const cancellation =
          status === "cancelled" ? runs.cancel(id) : undefined;
        expect((await runs.snapshot(scope)).recoverableLease).toBeUndefined();
        expect((await other.snapshot(scope)).recoverableLease).toBeUndefined();
        await expect(other.recover(lease)).rejects.toThrow(
          "still running or stopping",
        );

        finishStop();
        await cancellation;
        const recoverable = {
          ...lease,
          awaitingStopConfirmation: true,
        } as const;
        await expect
          .poll(async () => (await runs.snapshot(scope)).recoverableLease)
          .toEqual(recoverable);
        expect((await other.snapshot(scope)).recoverableLease).toEqual(
          recoverable,
        );
        await expect(start(runs, "success")).rejects.toThrow(
          "already owns this project",
        );
        await expect(runs.recover(recoverable)).rejects.toThrow(
          "CLI process may still be active",
        );
        expect(await store.readLease()).toEqual(recoverable);

        cliAlive = false;
        await runs.recover(recoverable);
        expect((await runs.snapshot(scope)).latest?.status).toBe(status);
        expect(await store.readLease()).toBeUndefined();
        await start(runs, "success");
        await expect
          .poll(async () => (await runs.snapshot(scope)).latest?.status)
          .toBe("succeeded");
      } finally {
        finishStop();
      }
    },
  );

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
