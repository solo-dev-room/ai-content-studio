import { spawn } from "node:child_process";
import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { CliRequest, ProcessOutcome } from "../application/workflow-runs";

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export const isHostAlive = (pid: number) => alive(pid);
export const isCliAlive = (pid: number) =>
  process.platform === "win32" ? alive(pid) : alive(-pid);

export async function missingWorkspaceArtifacts(root: string, paths: string[]) {
  const canonicalRoot = await realpath(root);
  const checks = await Promise.all(
    paths.map(async (path) => {
      try {
        const file = await realpath(resolve(canonicalRoot, path));
        const location = relative(canonicalRoot, file);
        return (
          Boolean(location) &&
          location !== ".." &&
          !location.startsWith(`..${sep}`) &&
          !isAbsolute(location) &&
          (await stat(file)).isFile()
        );
      } catch {
        return false;
      }
    }),
  );
  return paths.filter((_, index) => !checks[index]);
}

export async function runAiCli(
  root: string,
  request: CliRequest,
): Promise<ProcessOutcome> {
  const log = await open(request.logPath, "wx", 0o600);
  try {
    await log.write(
      "AI Content Studio workflow run (stdout and stderr follow)\n",
    );
    if (request.signal.aborted) return { status: "cancelled" };
    const env = { ...process.env };
    // A CLI launched by the extension host should not inherit Electron's internal launch mode.
    delete env.ELECTRON_RUN_AS_NODE;
    const grouped = process.platform !== "win32";
    const child = spawn(request.profile.command, request.profile.args, {
      cwd: root,
      env,
      shell: false,
      detached: grouped,
      windowsHide: true,
      stdio: ["pipe", log.fd, log.fd],
    });
    const input = child.stdin!; // stdio[0] is always a pipe.

    let failure: string | undefined;
    let escalation: Promise<void> | undefined;
    let finishEscalation: (() => void) | undefined;
    function terminate(signal: NodeJS.Signals) {
      if (child.pid === undefined) return;
      try {
        if (grouped) process.kill(-child.pid, signal);
        else if (child.exitCode === null && child.signalCode === null)
          child.kill(signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
          failure = "Could not stop the CLI process.";
        }
      }
    }

    function stop() {
      if (!escalation && child.pid !== undefined) {
        terminate("SIGTERM");
        escalation = new Promise((done) => {
          const timer = setTimeout(() => {
            terminate("SIGKILL");
            done();
          }, 1_000);
          finishEscalation = () => {
            clearTimeout(timer);
            done();
          };
        });
      }
    }

    request.signal.addEventListener("abort", stop);
    const closed = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((done) => child.once("close", (code, signal) => done({ code, signal })));
    child.on("error", (error: NodeJS.ErrnoException) => {
      failure =
        error.code === "ENOENT"
          ? "CLI executable was not found on PATH."
          : "Could not start the configured CLI executable.";
    });
    input.on("error", () => {
      if (!request.signal.aborted)
        failure ??= "The CLI closed its input before receiving the prompt.";
      stop();
    });
    const started = new Promise<void>((done) => {
      child.once("spawn", () => {
        void request
          .onStart(child.pid!)
          .then(() => {
            if (request.signal.aborted) stop();
            else input.end(request.prompt, "utf8");
          })
          .catch(() => {
            failure = "Could not persist the running process identity.";
            stop();
          })
          .finally(done);
      });
      child.once("error", () => done());
    });
    if (request.signal.aborted) stop();

    try {
      const result = await closed;
      await started;
      if (grouped && child.pid !== undefined && isCliAlive(child.pid)) stop();
      else finishEscalation?.();
      await escalation;
      if (grouped && child.pid !== undefined && isCliAlive(child.pid)) {
        return {
          status: "failed",
          error:
            "A CLI subprocess may still be running. Stop it before recovering the reservation.",
          processMayStillBeRunning: true,
        };
      }
      if (request.signal.aborted && !failure) return { status: "cancelled" };
      if (failure)
        return {
          status: "failed",
          error: failure,
          exitCode: result.code ?? undefined,
        };
      if (result.code === 0) return { status: "succeeded", exitCode: 0 };
      return {
        status: "failed",
        exitCode: result.code ?? undefined,
        error: result.signal
          ? `CLI exited with signal ${result.signal}.`
          : `CLI exited with code ${result.code}.`,
      };
    } finally {
      request.signal.removeEventListener("abort", stop);
    }
  } finally {
    await log.close();
  }
}
