import { describe, expect, it, vi } from "vitest";
import {
  createGitHubReviewSource,
  diffLines,
  gitHubReviewReference,
} from "./github-review-source";

const repository = { owner: "Studio", name: "Project" };
const ref = gitHubReviewReference(repository, "#42");
const head = "a".repeat(40);
const next = "b".repeat(40);
const merge = "c".repeat(40);
const base = "d".repeat(40);
const pull = "/repos/Studio/Project/pulls/42";
const pr = {
  number: 42,
  state: "open",
  draft: false,
  merged: false,
  node_id: "PR_node",
  title: "Article",
  user: { type: "User", login: "writer" },
  head: { sha: head, ref: "article" },
  base: { sha: base, ref: "main" },
};
const submission = (
  id: number,
  state: string,
  commit_id = head,
  login = "editor",
  type = "User",
) => ({
  id,
  state,
  commit_id,
  user: { type, login },
  body: "Check wording",
});

function setup() {
  let remote: Record<string, unknown> = { ...pr };
  let reviews = [submission(1, "APPROVED")];
  let mergeResponse: object = { merged: true, sha: merge };
  let approvalResponse: object = { state: "APPROVED" };
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const location = new URL(url);
    switch (location.pathname) {
      case pull:
        return Response.json(remote);
      case `${pull}/reviews`:
        return Response.json(
          init?.method === "POST" ? approvalResponse : reviews,
        );
      case `${pull}/merge`:
        return Response.json(mergeResponse);
      case `${pull}/files`: {
        const data = {
          filename: "article.md",
          status: "modified",
          patch: "@@ -1 +1 @@\n-old\n+new",
        };
        return location.searchParams.get("page") === "1"
          ? Response.json([data], {
              headers: { link: '<https://example.invalid/>; rel="next"' },
            })
          : Response.json([{ filename: "sketch.png", status: "added" }]);
      }
      case `${pull}/comments`:
        return Response.json(
          init?.method === "POST"
            ? { id: 5 }
            : [
                {
                  id: 5,
                  user: { login: "editor" },
                  body: "Change this",
                  path: "article.md",
                  line: 1,
                  side: "RIGHT",
                },
              ],
        );
      case "/repos/Studio/Project/issues/42/comments":
        return Response.json(
          init?.method === "POST"
            ? { id: 6 }
            : [{ id: 6, user: { login: "author" }, body: "Updated copy" }],
        );
      case "/repos/Studio/Project/issues/42/timeline":
        return Response.json([{ event: "merged", commit_id: merge }]);
      case "/graphql":
        return Response.json({
          data: {
            markPullRequestReadyForReview: { pullRequest: { isDraft: false } },
          },
        });
      default:
        return Response.json({}, { status: 404 });
    }
  });
  return {
    source: createGitHubReviewSource(
      async () => "fixture-token",
      fetch as typeof globalThis.fetch,
    ),
    fetch,
    setPr: (value: Record<string, unknown>) => {
      remote = { ...pr, ...value };
    },
    setReviews: (...value: typeof reviews) => {
      reviews = value;
    },
    setMergeResponse: (value: object) => {
      mergeResponse = value;
    },
    setApprovalResponse: (value: object) => {
      approvalResponse = value;
    },
  };
}

describe("GitHub pull request review provider", () => {
  it("accepts only a PR in the active production repository", () => {
    expect(
      gitHubReviewReference(
        repository,
        "https://github.com/STUDIO/Project/pull/42",
      ),
    ).toEqual(ref);
    for (const value of [
      "0",
      "https://example.org/studio/project/pull/42",
      "https://github.com/studio/other/pull/42",
      "https://github.com/studio/project/issues/42",
    ]) {
      expect(() => gitHubReviewReference(repository, value)).toThrow();
    }
  });

  it("loads changed files across pages and posts inline, general, ready and approval actions", async () => {
    const mock = setup();
    mock.setPr({ draft: true });
    const draft = await mock.source.read(repository, ref);
    expect(draft.phase).toBe("draft");
    const files = await mock.source.files(repository, draft);
    expect(files.map((file) => file.path)).toEqual([
      "article.md",
      "sketch.png",
    ]);
    const lines = diffLines(files[0].path, files[0].patch!);
    expect(lines.map(({ side, line }) => [side, line])).toEqual([
      ["LEFT", 1],
      ["RIGHT", 1],
    ]);
    const comments = await mock.source.comments(repository, draft);
    expect(comments).toEqual([
      expect.objectContaining({ status: "APPROVED", author: "editor" }),
      expect.objectContaining({ location: "article.md:1 (RIGHT)" }),
      expect.objectContaining({ body: "Updated copy" }),
    ]);
    await mock.source.comment(repository, draft, "Inline note", lines[1]);
    expect(mock.fetch.mock.lastCall).toEqual([
      `https://api.github.com${pull}/comments`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          body: "Inline note",
          commit_id: head,
          line: 1,
          side: "RIGHT",
          path: "article.md",
        }),
      }),
    ]);
    await mock.source.comment(repository, draft, "General note");
    expect(mock.fetch.mock.lastCall?.[0]).toContain("/issues/42/comments");
    await mock.source.ready(repository, draft);
    expect(mock.fetch.mock.lastCall?.[0]).toBe(
      "https://api.github.com/graphql",
    );
    mock.setPr({});
    const ready = await mock.source.read(repository, ref);
    await mock.source.approve(repository, ready);
    expect(mock.fetch.mock.lastCall?.[1]?.body).toBe(
      JSON.stringify({ event: "APPROVE", commit_id: head }),
    );
    mock.setApprovalResponse({ state: "COMMENTED" });
    await expect(mock.source.approve(repository, ready)).rejects.toThrow(
      "did not confirm",
    );
  });

  it("invalidates stale and dismissed approvals and observes external changes and finalization", async () => {
    const mock = setup();
    expect((await mock.source.read(repository, ref)).approved).toBe(true);
    mock.setPr({ head: { sha: next, ref: "article" } });
    expect((await mock.source.read(repository, ref)).approved).toBe(false);
    mock.setReviews(
      submission(1, "APPROVED", next),
      submission(2, "COMMENTED", next),
      submission(3, "APPROVED", next, "build", "Bot"),
      submission(4, "APPROVED", next, "writer"),
      submission(5, "CHANGES_REQUESTED", next, "reader"),
    );
    expect(await mock.source.read(repository, ref)).toMatchObject({
      approved: true,
      changesRequested: true,
    });
    mock.setReviews(
      submission(1, "DISMISSED", next),
      submission(2, "APPROVED", next, "build", "Bot"),
      submission(3, "APPROVED", next, "writer"),
    );
    expect((await mock.source.read(repository, ref)).approved).toBe(false);
    mock.setPr({ state: "closed", merged: true });
    expect(await mock.source.read(repository, ref)).toMatchObject({
      phase: "finalized",
      finalVersion: merge,
    });
  });

  it("rejects changed heads, bases and reviews and sends the expected commit to merge", async () => {
    const mock = setup();
    const shown = await mock.source.read(repository, ref);
    mock.setPr({ head: { sha: next, ref: "article" } });
    await expect(mock.source.finalize(repository, shown)).rejects.toThrow(
      "changed",
    );
    mock.setPr({ base: { sha: next, ref: "main" } });
    await expect(mock.source.approve(repository, shown)).rejects.toThrow(
      "changed",
    );
    mock.setPr({});
    mock.setReviews(submission(1, "DISMISSED"));
    await expect(mock.source.finalize(repository, shown)).rejects.toThrow(
      "needs approval",
    );
    expect(
      mock.fetch.mock.calls.some((call) => call[1]?.method === "PUT"),
    ).toBe(false);

    mock.setReviews(submission(1, "APPROVED"));
    mock.setMergeResponse({ merged: false });
    await expect(mock.source.finalize(repository, shown)).rejects.toThrow(
      "did not merge",
    );
    expect(mock.fetch.mock.lastCall).toEqual([
      `https://api.github.com${pull}/merge`,
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ sha: head }),
      }),
    ]);
    mock.setMergeResponse({ merged: true, sha: merge });
    await expect(
      mock.source.finalize(repository, shown),
    ).resolves.toBeUndefined();
  });
});
