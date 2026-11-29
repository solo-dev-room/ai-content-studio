import { expect, it, vi } from "vitest";
import { createProductionIssues } from "./production-issues";
import type { IssueSource } from "./production-issues";

it("does not query a previously selected issue after switching repositories", async () => {
  const old = { owner: "studio", name: "old" };
  const details = vi.fn<IssueSource["details"]>();
  const service = createProductionIssues(
    async () => ({ owner: "studio", name: "new" }),
    { list: vi.fn(), details },
  );
  await expect(
    service.details(old, 1, new AbortController().signal),
  ).rejects.toMatchObject({
    code: "unsupported-remote",
  });
  expect(details).not.toHaveBeenCalled();
});
