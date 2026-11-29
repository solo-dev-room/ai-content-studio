import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readGitHubRepository } from "./git-repository";
import { parseGitHubRemote } from "./github-remote";

const project = { owner: "solo-dev-room", name: "ai-content-studio" };

describe("GitHub origin", () => {
  it.each([
    "https://github.com/solo-dev-room/ai-content-studio.git",
    "git@github.com:solo-dev-room/ai-content-studio.git",
    "ssh://git@github.com/solo-dev-room/ai-content-studio.git",
    "ssh://git@ssh.github.com:443/solo-dev-room/ai-content-studio.git",
  ])("recognizes %s", (url) => {
    expect(parseGitHubRemote(url)).toEqual(project);
  });

  it.each([
    "https://github.com.example.test/owner/repo",
    "https://github.com@evil.example/owner/repo",
    "https://github.com/folder/../owner/repo",
    "https://github.com/owner/..",
    "https://github.com/owner/repo/issues",
    "file:///owner/repo",
  ])("rejects unsupported remote %s", (url) => {
    expect(() => parseGitHubRemote(url)).toThrow("unsupported-remote");
  });

  it("reads origin from a repository root and rejects nested/ambiguous workspaces", async () => {
    const folder = mkdtempSync(join(tmpdir(), "acs-git-test-"));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: folder, stdio: "ignore" });
      git("init");
      await expect(readGitHubRepository(folder)).rejects.toMatchObject({
        code: "unsupported-remote",
      });
      git(
        "remote",
        "add",
        "origin",
        "git@github.com:solo-dev-room/ai-content-studio.git",
      );
      await expect(readGitHubRepository(folder)).resolves.toEqual(project);
      const nested = join(folder, "nested");
      mkdirSync(nested);
      await expect(readGitHubRepository(nested)).rejects.toMatchObject({
        code: "not-repository-root",
      });
      git(
        "config",
        "--add",
        "remote.origin.url",
        "https://github.com/example/other.git",
      );
      await expect(readGitHubRepository(folder)).rejects.toMatchObject({
        code: "unsupported-remote",
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
