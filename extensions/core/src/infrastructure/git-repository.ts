import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ProductionIssuesError } from "../application/production-issues";
import { parseGitHubRemote } from "./github-remote";

const run = promisify(execFile);

async function git(folder: string, ...args: string[]) {
  return (
    await run("git", args, {
      cwd: folder,
      encoding: "utf8",
      timeout: 5_000,
      maxBuffer: 64 * 1024,
    })
  ).stdout;
}

export async function assertReviewCheckout(
  folder: string,
  branch: string,
  revision: string,
) {
  const [head, localBranch] = await Promise.all([
    git(folder, "rev-parse", "HEAD"),
    git(folder, "symbolic-ref", "--quiet", "--short", "HEAD"),
  ]).catch(() => []);
  if (head?.trim() !== revision || localBranch?.trim() !== branch)
    throw new Error(
      "Check out the PR head branch at the displayed revision in this production folder before requesting corrections.",
    );
}

export async function readGitHubRepository(folder: string) {
  const [inside, prefix] = (
    await git(
      folder,
      "rev-parse",
      "--is-inside-work-tree",
      "--show-prefix",
    ).catch((error: { code?: number | string }) => {
      throw new ProductionIssuesError(
        error.code === 128 ? "not-repository-root" : "git-unavailable",
      );
    })
  ).split(/\r?\n/);
  if (inside !== "true" || prefix !== "") {
    throw new ProductionIssuesError("not-repository-root");
  }

  const output = await git(
    folder,
    "config",
    "--local",
    "--get-all",
    "remote.origin.url",
  ).catch((error: { code?: number | string }) => {
    throw new ProductionIssuesError(
      error.code === 1 ? "unsupported-remote" : "git-unavailable",
    );
  });
  const remotes = output.trim().split(/\r?\n/);
  if (remotes.length !== 1)
    throw new ProductionIssuesError("unsupported-remote");
  return parseGitHubRemote(remotes[0]);
}
