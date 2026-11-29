import { createHash, randomUUID } from "node:crypto";
import {
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { RunLease, WorkflowRunStore } from "../application/workflow-runs";
import type {
  ReviewReference,
  WorkflowReview,
} from "../domain/workflow-review";
import type { WorkflowRun } from "../domain/workflow-run";
import { logLimitBytes } from "./sanitized-run-log";

const runStatuses = [
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "timed-out",
  "interrupted",
];
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function errorCode(error: unknown) {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isLease(value: unknown): value is RunLease {
  if (!value || typeof value !== "object") return false;
  const lease = value as Partial<RunLease>;
  return (
    typeof lease.id === "string" &&
    idPattern.test(lease.id) &&
    positiveInteger(lease.hostPid) &&
    (lease.childPid === undefined || positiveInteger(lease.childPid)) &&
    (lease.awaitingStopConfirmation === undefined ||
      (lease.awaitingStopConfirmation === true &&
        positiveInteger(lease.childPid)))
  );
}

function isReference(value: unknown): value is ReviewReference {
  if (!value || typeof value !== "object") return false;
  const reference = value as Partial<ReviewReference>;
  return (
    typeof reference.provider === "string" &&
    Boolean(reference.provider) &&
    typeof reference.target === "string" &&
    Boolean(reference.target)
  );
}

function isReview(value: unknown): value is WorkflowReview {
  if (!value || typeof value !== "object") return false;
  const review = value as Partial<WorkflowReview>;
  const completion = review.completion;
  return (
    typeof review.issueKey === "string" &&
    typeof review.stepId === "string" &&
    typeof review.stepConfig === "string" &&
    isReference(review.reference) &&
    (completion === undefined ||
      (completion &&
        typeof completion.revision === "string" &&
        typeof completion.completedAt === "string" &&
        (completion.finalVersion === undefined ||
          typeof completion.finalVersion === "string")))
  );
}

function isRun(value: unknown): value is WorkflowRun {
  if (!value || typeof value !== "object") return false;
  const run = value as Partial<WorkflowRun>;
  return (
    typeof run.id === "string" &&
    idPattern.test(run.id) &&
    typeof run.issueKey === "string" &&
    typeof run.stepId === "string" &&
    typeof run.stepConfig === "string" &&
    typeof run.startedAt === "string" &&
    typeof run.status === "string" &&
    runStatuses.includes(run.status) &&
    (run.endedAt === undefined || typeof run.endedAt === "string") &&
    (run.completedAt === undefined ||
      (run.status === "succeeded" && typeof run.completedAt === "string")) &&
    (run.exitCode === undefined || Number.isSafeInteger(run.exitCode)) &&
    (run.error === undefined || typeof run.error === "string") &&
    (run.revises === undefined ||
      (run.revises &&
        isReference(run.revises.reference) &&
        typeof run.revises.revision === "string"))
  );
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw new Error("Could not read local workflow state.", { cause: error });
  }
}

async function remove(path: string) {
  await unlink(path).catch((error: unknown) => {
    if (errorCode(error) !== "ENOENT") throw error;
  });
}

export function makeWorkflowRunStore(
  storage: string,
  projectRoot: string,
): WorkflowRunStore {
  const dir = join(
    storage,
    "workflow-runs",
    createHash("sha256").update(projectRoot).digest("hex"),
  );
  const stateFile = join(dir, "runs.json");
  const reviewFile = join(dir, "reviews.json");
  const leaseFile = join(dir, "active.json");
  const recoveryFile = (id: string) =>
    join(dir, `recovery-${checkedId(id)}.json`);

  async function prepare(data: WorkflowRun[] | WorkflowReview[] | RunLease) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, `.${randomUUID()}.tmp`);
    await writeFile(temp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    return temp;
  }

  async function replace(
    path: string,
    payload: WorkflowRun[] | WorkflowReview[] | RunLease,
  ) {
    const temp = await prepare(payload);
    try {
      await rename(temp, path);
    } finally {
      await remove(temp);
    }
  }

  // Publish a complete lease atomically. Readers never see a partially written reservation.
  async function exclusive(path: string, lease: RunLease) {
    const temp = await prepare(lease);
    try {
      await link(temp, path);
      return true;
    } catch (error) {
      if (errorCode(error) === "EEXIST") return false;
      throw error;
    } finally {
      await remove(temp);
    }
  }

  async function readLease() {
    const value = await readJson(leaseFile);
    if (value === undefined) return;
    if (!isLease(value))
      throw new Error("Local workflow reservation is invalid.");
    return value;
  }

  return {
    async readRuns() {
      const value = await readJson(stateFile);
      if (value === undefined) return [];
      if (!Array.isArray(value) || !value.every(isRun))
        throw new Error("Local workflow history is invalid.");
      return value;
    },
    saveRuns: (runs) => replace(stateFile, runs),
    async readReviews() {
      const value = await readJson(reviewFile);
      if (value === undefined) return [];
      if (!Array.isArray(value) || !value.every(isReview))
        throw new Error("Local workflow reviews are invalid.");
      return value;
    },
    saveReviews: (reviews) => replace(reviewFile, reviews),
    readLease,
    acquire: (lease) => exclusive(leaseFile, lease),
    async updateLease(lease) {
      if ((await readLease())?.id !== lease.id)
        throw new Error("Lost workflow reservation.");
      await replace(leaseFile, lease);
    },
    async release(lease) {
      if ((await readLease())?.id === lease.id) await remove(leaseFile);
    },
    claimRecovery: (lease) => exclusive(recoveryFile(lease.id), lease),
    endRecovery: (lease) => remove(recoveryFile(lease.id)),
    logPath: (id) => join(dir, `${checkedId(id)}.log`),
    deleteLog: (id) => remove(join(dir, `${checkedId(id)}.log`)),
    async pruneLogs(keep) {
      const retained = new Set(keep);
      for (const name of await readdir(dir)) {
        const id = name.slice(0, -4);
        if (!name.endsWith(".log") || !idPattern.test(id)) continue;
        const path = join(dir, name);
        if (!retained.has(id) || (await stat(path)).size > logLimitBytes)
          await remove(path);
      }
    },
  };
}

function checkedId(id: string) {
  if (!idPattern.test(id)) throw new Error("Invalid workflow run ID.");
  return id;
}
