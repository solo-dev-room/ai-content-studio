import { ProductionIssuesError } from "../application/production-issues";
import type { IssueSource } from "../application/production-issues";
import type {
  IssueComment,
  ProductionIssue,
  ProjectRepository,
} from "../domain/production-issue";

type ApiRecord = Record<string, unknown>;

function record(value: unknown): ApiRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ProductionIssuesError("unexpected-response");
  }
  return value as ApiRecord;
}

function records(value: unknown): ApiRecord[] {
  if (!Array.isArray(value))
    throw new ProductionIssuesError("unexpected-response");
  return value.map(record);
}

function text(value: unknown): string {
  if (typeof value !== "string")
    throw new ProductionIssuesError("unexpected-response");
  return value;
}

function issue(value: ApiRecord): ProductionIssue {
  const { number, title, state } = value;
  if (
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    (state !== "open" && state !== "closed")
  ) {
    throw new ProductionIssuesError("unexpected-response");
  }
  return { number, title: text(title), state };
}

function author(value: ApiRecord): string {
  return value.user === null
    ? "Deleted account"
    : text(record(value.user).login);
}

function comment(value: ApiRecord): IssueComment {
  return {
    author: author(value),
    updatedAt: text(value.updated_at),
    body: text(value.body ?? ""),
  };
}

function apiPath({ owner, name }: ProjectRepository) {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues`;
}

export function createGitHubIssueSource(
  getAccessToken: () => Promise<string | undefined>,
  request: typeof fetch = fetch,
): IssueSource {
  async function token(signal: AbortSignal) {
    signal.throwIfAborted();
    const accessToken = await getAccessToken().catch(() => undefined);
    signal.throwIfAborted();
    if (!accessToken) throw new ProductionIssuesError("sign-in");
    return accessToken;
  }

  async function get(path: string, accessToken: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    let response: Response;
    try {
      response = await request(`https://api.github.com${path}`, {
        method: "GET",
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "AI-Content-Studio",
          Authorization: `Bearer ${accessToken}`,
          "X-GitHub-Api-Version": "2026-03-10",
        },
        redirect: "error",
        signal: deadline,
      });
    } catch {
      signal.throwIfAborted();
      throw new ProductionIssuesError("network");
    }
    if (response.status === 401) throw new ProductionIssuesError("sign-in");
    if (
      response.status === 429 ||
      (response.status === 403 &&
        (response.headers.get("x-ratelimit-remaining") === "0" ||
          response.headers.has("retry-after")))
    ) {
      throw new ProductionIssuesError("rate-limited");
    }
    if (response.status === 403) throw new ProductionIssuesError("forbidden");
    if (response.status === 404) throw new ProductionIssuesError("not-found");
    if (!response.ok) throw new ProductionIssuesError("network");

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      signal.throwIfAborted();
      throw new ProductionIssuesError(
        deadline.aborted ? "network" : "unexpected-response",
      );
    }
    return {
      data,
      hasNext: /;\s*rel="next"/i.test(response.headers.get("link") ?? ""),
    };
  }

  return {
    async list(repository, page, signal) {
      const accessToken = await token(signal);
      const { data, hasNext } = await get(
        `${apiPath(repository)}?state=all&sort=created&direction=desc&per_page=30&page=${page}`,
        accessToken,
        signal,
      );
      return {
        issues: records(data)
          .filter((item) => !("pull_request" in item))
          .map(issue),
        hasNext,
      };
    },
    async details(repository, number, signal) {
      const accessToken = await token(signal);
      const path = `${apiPath(repository)}/${number}`;
      const { data } = await get(path, accessToken, signal);
      const item = record(data);
      if ("pull_request" in item) throw new ProductionIssuesError("not-found");
      const summary = issue(item);
      const comments: IssueComment[] = [];
      for (let page = 1; ; page++) {
        const result = await get(
          `${path}/comments?per_page=100&page=${page}`,
          accessToken,
          signal,
        );
        comments.push(...records(result.data).map(comment));
        if (!result.hasNext) break;
      }
      return {
        ...summary,
        author: author(item),
        updatedAt: text(item.updated_at),
        body: text(item.body ?? ""),
        comments,
      };
    },
  };
}
