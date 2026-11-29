import { ProductionIssuesError } from "../application/production-issues";
import type { ProjectRepository } from "../domain/production-issue";

export function parseGitHubRemote(remote: string): ProjectRepository {
  const ssh = /^git@github\.com:([^\s]+)$/i.exec(remote);
  let path = ssh?.[1];
  if (!path) {
    let url: URL;
    try {
      url = new URL(remote);
    } catch {
      throw new ProductionIssuesError("unsupported-remote");
    }

    const https =
      url.protocol === "https:" && url.hostname === "github.com" && !url.port;
    const sshUrl =
      url.protocol === "ssh:" &&
      url.username === "git" &&
      !url.password &&
      ((url.hostname === "github.com" && (!url.port || url.port === "22")) ||
        (url.hostname === "ssh.github.com" && url.port === "443"));
    if ((!https && !sshUrl) || url.search || url.hash) {
      throw new ProductionIssuesError("unsupported-remote");
    }
    // Parse the original path so URL's dot-segment normalization cannot hide invalid input.
    path = remote.match(/^[a-z]+:\/\/[^/]+\/(.*)$/i)?.[1];
  }

  const parts = /^([a-z0-9-]+)\/([a-z0-9_.-]+)\/?$/i.exec(path ?? "");
  const name = parts?.[2].replace(/\.git$/i, "");
  if (!parts || !name || name === "." || name === "..") {
    throw new ProductionIssuesError("unsupported-remote");
  }
  return { owner: parts[1], name };
}
