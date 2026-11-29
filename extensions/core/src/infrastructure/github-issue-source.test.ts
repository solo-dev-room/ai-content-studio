import { describe, expect, it, vi } from "vitest";
import { createGitHubIssueSource } from "./github-issue-source";

const repo = { owner: "studio", name: "production" };
const root = "https://api.github.com/repos/studio/production/issues";
const signal = () => new AbortController().signal;
const issue = {
  number: 7,
  title: "記事原稿",
  state: "open",
  body: "## 記事の要件\n\n- 見出しを追加",
  user: { login: "issue-author" },
  updated_at: "2026-11-28T00:00:00Z",
};
const note = {
  user: { login: "author" },
  body: "追加指示",
  updated_at: "2026-11-29T00:00:00Z",
};

describe("GitHub issue source", () => {
  it("lists open and closed issues without PRs and exposes pagination", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        [
          issue,
          { number: 8, title: "完了", state: "closed" },
          {
            number: 9,
            title: "Pull Request",
            state: "open",
            pull_request: {},
          },
        ],
        { headers: { link: '<https://example.invalid>; rel="next"' } },
      ),
    );
    const source = createGitHubIssueSource(async () => "fake-token", request);
    await expect(source.list(repo, 2, signal())).resolves.toEqual({
      issues: [
        { number: 7, title: "記事原稿", state: "open" },
        { number: 8, title: "完了", state: "closed" },
      ],
      hasNext: true,
    });
    expect(request).toHaveBeenCalledWith(
      `${root}?state=all&sort=created&direction=desc&per_page=30&page=2`,
      expect.objectContaining({
        method: "GET",
        redirect: "error",
        headers: expect.objectContaining({
          Authorization: "Bearer fake-token",
        }),
      }),
    );
  });

  it("preserves Markdown and returns the issue and comments with author and update time", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(issue))
      .mockResolvedValueOnce(
        Response.json([note], {
          headers: { link: '<https://example.invalid>; rel="next"' },
        }),
      )
      .mockResolvedValueOnce(
        Response.json([{ ...note, user: null, body: null }]),
      );
    const source = createGitHubIssueSource(async () => "fake-token", request);
    await expect(source.details(repo, 7, signal())).resolves.toEqual({
      number: issue.number,
      title: issue.title,
      state: issue.state,
      body: issue.body,
      author: issue.user.login,
      updatedAt: issue.updated_at,
      comments: [
        { author: "author", body: "追加指示", updatedAt: note.updated_at },
        { author: "Deleted account", body: "", updatedAt: note.updated_at },
      ],
    });
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      `${root}/7`,
      `${root}/7/comments?per_page=100&page=1`,
      `${root}/7/comments?per_page=100&page=2`,
    ]);
  });

  it("does not query GitHub without a session", async () => {
    const request = vi.fn<typeof fetch>();
    const source = createGitHubIssueSource(async () => undefined, request);
    await expect(source.list(repo, 1, signal())).rejects.toMatchObject({
      code: "sign-in",
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("does not expose a pull request as issue details", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ...issue, pull_request: {} }));
    const source = createGitHubIssueSource(async () => "fake-token", request);
    await expect(source.details(repo, 7, signal())).rejects.toMatchObject({
      code: "not-found",
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    { status: 401, code: "sign-in" },
    { status: 403, code: "forbidden" },
    {
      status: 403,
      headers: { "x-ratelimit-remaining": "0" },
      code: "rate-limited",
    },
    { status: 404, code: "not-found" },
    { status: 429, code: "rate-limited" },
    { status: 502, code: "network" },
  ])("maps HTTP $status to $code", async ({ status, headers, code }) => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status, headers }));
    const source = createGitHubIssueSource(async () => "fake-token", request);
    await expect(source.list(repo, 1, signal())).rejects.toMatchObject({
      code,
    });
  });

  it("classifies communication and malformed-response failures separately", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(Response.json([{ ...issue, title: null }]));
    const source = createGitHubIssueSource(async () => "fake-token", request);
    await expect(source.list(repo, 1, signal())).rejects.toMatchObject({
      code: "network",
    });
    await expect(source.list(repo, 1, signal())).rejects.toMatchObject({
      code: "unexpected-response",
    });
  });

  it("does not make requests after cancellation", async () => {
    const request = vi.fn<typeof fetch>();
    const source = createGitHubIssueSource(async () => "fake-token", request);
    await expect(
      source.list(repo, 1, AbortSignal.abort()),
    ).rejects.toHaveProperty("name", "AbortError");
    expect(request).not.toHaveBeenCalled();
  });
});
