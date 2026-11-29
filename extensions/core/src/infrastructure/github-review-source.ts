import type { ProjectRepository } from "../domain/production-issue";
import { assertReviewRevision } from "../domain/workflow-review";
import type { ReviewReference, ReviewState } from "../domain/workflow-review";

const provider = "github-pr";
type ApiObject = Record<string, unknown>;
export interface DiffLine {
  path: string;
  line: number;
  side: "LEFT" | "RIGHT";
  text: string;
}
export interface ReviewComment {
  id: string;
  author: string;
  body: string;
  location?: string;
  status?: string;
}
export interface GitHubReview extends ReviewState {
  number: number;
  nodeId: string;
  title: string;
  base: string;
  headBranch: string;
  baseBranch: string;
  url: string;
}

function object(value: unknown): ApiObject {
  if (typeof value !== "object" || !value || Array.isArray(value))
    throw new Error("GitHub returned an invalid review response.");
  return value as ApiObject;
}
function string(value: unknown) {
  if (typeof value !== "string")
    throw new Error("GitHub returned an invalid review response.");
  return value;
}
function sha(value: unknown) {
  const hash = string(value);
  if (!/^[a-f0-9]{40}$/.test(hash))
    throw new Error("GitHub returned an invalid revision.");
  return hash;
}
function number(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error("GitHub returned an invalid review number.");
  return value;
}

export function gitHubReviewReference(
  repository: ProjectRepository,
  input: string,
): ReviewReference {
  const repo = `${repository.owner}/${repository.name}`.toLowerCase();
  const raw = input.trim();
  const urlMatch =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/i.exec(raw);
  const digits = urlMatch?.[2] ?? /^#?(\d+)$/.exec(raw)?.[1];
  if (!digits || (urlMatch && urlMatch[1].toLowerCase() !== repo))
    throw new Error(
      "Enter a PR number or GitHub PR URL in this production repository.",
    );
  const id = Number(digits);
  if (!Number.isSafeInteger(id) || id < 1)
    throw new Error("Enter a valid PR number.");
  return { provider, target: `https://github.com/${repo}/pull/${id}` };
}

function referenceNumber(
  repository: ProjectRepository,
  reference: ReviewReference,
) {
  if (
    reference.provider !== provider ||
    gitHubReviewReference(repository, reference.target).target !==
      reference.target
  )
    throw new Error(
      "This review target is unavailable for the current project.",
    );
  return Number(reference.target.split("/").at(-1));
}

function author(item: ApiObject) {
  return item.user ? string(object(item.user).login) : "Deleted account";
}

export function diffLines(path: string, patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let left = 0;
  let right = 0;
  let inHunk = false;
  for (const text of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      left = Number(hunk[1]);
      right = Number(hunk[2]);
      inHunk = true;
    } else if (inHunk && text.startsWith("-")) {
      lines.push({ path, line: left++, side: "LEFT", text });
    } else if (inHunk && text.startsWith("+")) {
      lines.push({ path, line: right++, side: "RIGHT", text });
    } else if (inHunk && text.startsWith(" ")) {
      left++;
      right++;
    }
  }
  return lines;
}

function reviewDecision(
  reviews: ApiObject[],
  revision: string,
  prAuthor: string,
) {
  const decisions = new Map<string, ApiObject>();
  for (const review of [...reviews].sort(
    (a, b) => number(a.id) - number(b.id),
  )) {
    if (!review.user || object(review.user).type !== "User") continue;
    const login = author(review).toLowerCase();
    if (login === prAuthor.toLowerCase()) continue;
    if (
      ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(
        string(review.state),
      )
    )
      decisions.set(login, review);
  }
  const latest = [...decisions.values()];
  return {
    approved: latest.some(
      (review) => review.state === "APPROVED" && review.commit_id === revision,
    ),
    changesRequested: latest.some(
      (review) => review.state === "CHANGES_REQUESTED",
    ),
  };
}

export function createGitHubReviewSource(
  getAccessToken: () => Promise<string | undefined>,
  request: typeof fetch = fetch,
) {
  async function api(path: string, method = "GET", input?: object) {
    const token = await getAccessToken().catch(() => undefined);
    if (!token)
      throw new Error(
        "Connect to GitHub in VS Code to use pull request reviews.",
      );
    let response: Response;
    try {
      response = await request(`https://api.github.com${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "AI-Content-Studio",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2026-03-10",
          ...(input ? { "Content-Type": "application/json" } : {}),
        },
        body: input && JSON.stringify(input),
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error(
        "Could not reach GitHub. Reopen the review to check the current state.",
      );
    }
    if (!response.ok) {
      const hint =
        response.status === 401
          ? "Reconnect to GitHub."
          : response.status === 403 || response.status === 404
            ? "Check repository access, permissions or rate limits."
            : "Check the current PR state and repository rules on GitHub.";
      throw new Error(
        `GitHub rejected the review request (HTTP ${response.status}). ${hint}`,
      );
    }
    try {
      return {
        data: (await response.json()) as unknown,
        hasNext: /;\s*rel="next"/i.test(response.headers.get("link") ?? ""),
      };
    } catch {
      throw new Error(
        "GitHub returned an invalid review response. Reopen the review to check its state.",
      );
    }
  }
  async function list(path: string) {
    const items: ApiObject[] = [];
    for (let page = 1; ; page++) {
      const { data, hasNext } = await api(`${path}?per_page=100&page=${page}`);
      if (!Array.isArray(data))
        throw new Error("GitHub returned an invalid review list.");
      items.push(...data.map(object));
      if (!hasNext) return items;
    }
  }

  function paths(repository: ProjectRepository, reference: ReviewReference) {
    const id = referenceNumber(repository, reference);
    const repo = `/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`;
    return { pull: `${repo}/pulls/${id}`, issue: `${repo}/issues/${id}`, id };
  }

  async function pullState(
    pull: string,
    reference: ReviewReference,
    id: number,
  ) {
    const { data } = await api(pull);
    const pr = object(data);
    if (
      number(pr.number) !== id ||
      (pr.state !== "open" && pr.state !== "closed") ||
      typeof pr.merged !== "boolean" ||
      typeof pr.draft !== "boolean" ||
      (pr.merged && pr.state !== "closed")
    )
      throw new Error("GitHub returned an invalid pull request state.");
    const phase = pr.merged
      ? "finalized"
      : pr.state === "closed"
        ? "closed"
        : pr.draft
          ? "draft"
          : "open";
    const head = object(pr.head);
    const base = object(pr.base);
    return {
      reference,
      number: id,
      title: string(pr.title),
      nodeId: string(pr.node_id),
      url: reference.target,
      revision: sha(head.sha),
      headBranch: string(head.ref),
      base: sha(base.sha),
      baseBranch: string(base.ref),
      phase,
      author: author(pr),
    } as const;
  }

  function checkVersion(
    expected: GitHubReview,
    current: Omit<GitHubReview, "approved" | "changesRequested">,
  ) {
    if (
      expected.revision !== current.revision ||
      expected.base !== current.base ||
      expected.phase !== current.phase ||
      expected.baseBranch !== current.baseBranch
    )
      throw new Error(
        "The PR changed. Reopen the review and check the current diff.",
      );
  }

  async function read(
    repository: ProjectRepository,
    reference: ReviewReference,
  ): Promise<GitHubReview> {
    const { pull, issue, id } = paths(repository, reference);
    const before = await pullState(pull, reference, id);
    const [reviews, timeline] = await Promise.all([
      list(`${pull}/reviews`),
      before.phase === "finalized" ? list(`${issue}/timeline`) : [],
    ]);
    const current = await pullState(pull, reference, id);
    checkVersion(
      { ...before, approved: false, changesRequested: false },
      current,
    );
    // The merge event carries the landed commit; current PR payloads may omit it.
    const merged = [...timeline]
      .reverse()
      .find((event) => event.event === "merged");
    return {
      ...current,
      finalVersion: merged ? sha(merged.commit_id) : undefined,
      ...reviewDecision(reviews, current.revision, current.author),
    };
  }

  async function check(repository: ProjectRepository, expected: GitHubReview) {
    const { pull, id } = paths(repository, expected.reference);
    checkVersion(expected, await pullState(pull, expected.reference, id));
  }

  return {
    read,
    check,
    async files(repository: ProjectRepository, review: GitHubReview) {
      const files = await list(
        `${paths(repository, review.reference).pull}/files`,
      );
      await check(repository, review);
      return files.map((item) => ({
        path: string(item.filename),
        status: string(item.status),
        patch: typeof item.patch === "string" ? item.patch : undefined,
      }));
    },
    async comments(
      repository: ProjectRepository,
      review: GitHubReview,
    ): Promise<ReviewComment[]> {
      const { pull, issue } = paths(repository, review.reference);
      const [reviews, inline, general] = await Promise.all([
        list(`${pull}/reviews`),
        list(`${pull}/comments`),
        list(`${issue}/comments`),
      ]);
      await check(repository, review);
      return [
        ...reviews
          .filter((item) => item.state !== "PENDING")
          .map((item) => ({
            id: `review-${number(item.id)}`,
            author: author(item),
            body: string(item.body ?? ""),
            status: `${string(item.state)}${item.commit_id === review.revision ? "" : " · earlier revision"}`,
          })),
        ...inline.map((item) => ({
          id: `inline-${number(item.id)}`,
          author: author(item),
          body: string(item.body ?? ""),
          location: `${string(item.path)}${typeof item.line === "number" ? `:${item.line} (${string(item.side)})` : " (outdated or file-level)"}`,
        })),
        ...general.map((item) => ({
          id: `comment-${number(item.id)}`,
          author: author(item),
          body: string(item.body ?? ""),
        })),
      ];
    },
    async comment(
      repository: ProjectRepository,
      review: GitHubReview,
      body: string,
      line?: DiffLine,
    ) {
      await check(repository, review);
      const { pull, issue } = paths(repository, review.reference);
      if (review.phase !== "open" && review.phase !== "draft")
        throw new Error("Choose an open PR to register a review comment.");
      await api(
        line ? `${pull}/comments` : `${issue}/comments`,
        "POST",
        line
          ? {
              body,
              commit_id: review.revision,
              line: line.line,
              side: line.side,
              path: line.path,
            }
          : { body },
      );
    },
    async ready(repository: ProjectRepository, review: GitHubReview) {
      await check(repository, review);
      if (review.phase !== "draft")
        throw new Error("This pull request is no longer a draft.");
      const { data } = await api("/graphql", "POST", {
        query:
          "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }",
        variables: { id: review.nodeId },
      });
      const payload = object(data);
      if (
        payload.errors ||
        object(
          object(object(payload.data).markPullRequestReadyForReview)
            .pullRequest,
        ).isDraft !== false
      )
        throw new Error(
          "GitHub could not mark this PR ready for review. Check your permissions and refresh.",
        );
    },
    async approve(repository: ProjectRepository, review: GitHubReview) {
      await check(repository, review);
      const { data } = await api(
        `${paths(repository, review.reference).pull}/reviews`,
        "POST",
        { event: "APPROVE", commit_id: review.revision },
      );
      if (object(data).state !== "APPROVED")
        throw new Error(
          "GitHub did not confirm the approval. Refresh the review.",
        );
    },
    async finalize(repository: ProjectRepository, review: GitHubReview) {
      const fresh = await read(repository, review.reference);
      assertReviewRevision(review, fresh);
      checkVersion(review, fresh);
      if (fresh.phase !== "open" || !fresh.approved || fresh.changesRequested)
        throw new Error(
          "The current PR revision needs approval before merging.",
        );
      const { data } = await api(
        `${paths(repository, review.reference).pull}/merge`,
        "PUT",
        {
          sha: fresh.revision,
        },
      );
      const result = object(data);
      if (result.merged !== true)
        throw new Error(
          "GitHub did not merge the PR. Check its current state and repository rules.",
        );
      sha(result.sha);
    },
  };
}

export type GitHubReviewSource = ReturnType<typeof createGitHubReviewSource>;
