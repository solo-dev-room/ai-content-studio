import * as vscode from "vscode";
import type {
  CliProfile,
  IssueInstructions,
  RunScope,
  WorkflowRuns,
} from "../application/workflow-runs";
import type { ProjectRepository } from "../domain/production-issue";
import type { WorkflowStep } from "../domain/project-workflow";
import { waitingForRevision } from "../domain/workflow-review";
import type {
  RevisionContext,
  WorkflowReview,
} from "../domain/workflow-review";
import { stepConfig } from "../domain/workflow-run";
import { assertReviewCheckout } from "../infrastructure/git-repository";
import {
  diffLines,
  gitHubReviewReference,
} from "../infrastructure/github-review-source";
import type {
  DiffLine,
  GitHubReview,
  GitHubReviewSource,
} from "../infrastructure/github-review-source";

export type ReviewPreview = (
  scope: RunScope,
  step: WorkflowStep,
  profile: CliProfile,
  instructions: IssueInstructions,
  extra: string,
  revision?: RevisionContext,
) => Promise<boolean>;

interface Options {
  source: GitHubReviewSource;
  repository: ProjectRepository;
  step: WorkflowStep;
  linked?: WorkflowReview;
  current: boolean;
  runs: WorkflowRuns;
  fresh(): Promise<{ scope: RunScope; root: string }>;
  showPreview(name: string, text: string): Promise<void>;
  reviewPreview: ReviewPreview;
  cliProfile(alias: string): CliProfile;
}

interface ReviewAction extends vscode.QuickPickItem {
  run?(): Promise<void>;
}

async function confirm(message: string, label: string) {
  return (
    (await vscode.window.showWarningMessage(
      message,
      { modal: true },
      label,
    )) === label
  );
}

export async function openGitHubReview({
  source,
  repository,
  step,
  linked,
  current,
  runs,
  fresh,
  showPreview,
  reviewPreview,
  cliProfile,
}: Options) {
  async function link(replacing?: GitHubReview) {
    const input = await vscode.window.showInputBox({
      title: `Link a GitHub pull request to ${step.name}`,
      prompt: "Enter a PR number or URL in this production repository.",
      ignoreFocusOut: true,
    });
    if (input === undefined) return;
    const reference = gitHubReviewReference(repository, input);
    const selected = await source.read(repository, reference);
    if (
      !(await confirm(
        `Link ${selected.url} — ${selected.title} to this issue and step?`,
        "Link PR",
      ))
    )
      return;
    await runs.linkReview(
      (await fresh()).scope,
      step,
      reference,
      async () => {
        await source.check(repository, selected);
        return source.read(repository, reference);
      },
      replacing && {
        reference: replacing.reference,
        read: () => source.read(repository, replacing.reference),
      },
    );
    void vscode.window.showInformationMessage(
      "PR linked. Reopen Workflow Run to review it.",
    );
  }

  if (!linked) return link();
  const completion =
    linked.stepConfig === stepConfig(step) ? linked.completion : undefined;
  const reference = linked.reference;
  const review = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Reading the current GitHub review state",
    },
    () => source.read(repository, reference),
  );
  const bound = await fresh();
  const snapshot = await runs.snapshot(bound.scope);
  const latest = snapshot.history.find(
    (attempt) => attempt.stepConfig === stepConfig(step),
  );
  const awaitingRevision = waitingForRevision(latest, review);
  const failedRevision = Boolean(
    latest?.revises && latest.status !== "succeeded",
  );
  const open = review.phase === "open" || review.phase === "draft";
  const status = review.changesRequested
    ? "Changes requested"
    : review.approved
      ? "Approved"
      : "Awaiting approval";
  const actions: ReviewAction[] = [
    {
      label: `PR #${review.number} · ${review.phase} · ${status}`,
      detail: `${review.headBranch} @ ${review.revision} → ${review.baseBranch}`,
    },
    { label: "View changed files and diff", run: viewFiles },
    { label: "View review comments", run: viewComments },
    {
      label: "Open pull request on GitHub",
      run: async () => {
        await vscode.env.openExternal(vscode.Uri.parse(review.url));
      },
    },
  ];
  if (latest?.revises)
    actions.unshift({
      label: `Correction CLI: ${latest.status}`,
      detail: awaitingRevision
        ? "Waiting for a new revision to be pushed to the linked PR."
        : `Correction requested against ${latest.revises.revision}.`,
    });
  if (review.phase === "finalized")
    actions.unshift({
      label: review.finalVersion
        ? `Finalized artifact: ${review.finalVersion}`
        : "Merged on GitHub · waiting for the finalized revision",
    });
  if (completion)
    actions.unshift({
      label: `Step completed at revision ${completion.revision}`,
      detail:
        completion.revision === review.revision
          ? undefined
          : "The current PR revision differs from the recorded completion.",
    });
  if (!snapshot.busy) {
    if (open) {
      actions.push({ label: "Add review comment", run: () => postComment() });
      if (current && step.execution.kind === "skill")
        actions.push({
          label: "Request corrections with AI CLI",
          run: requestCorrections,
        });
    }
    if (review.phase === "closed" && current && !completion)
      actions.push({ label: "Replace closed PR", run: () => link(review) });
    if (review.phase === "draft")
      actions.push({
        label: "Mark PR ready for review",
        run: async () => {
          if (
            await confirm(
              `Mark PR #${review.number} ready for review on GitHub?`,
              "Mark ready",
            )
          )
            await mutate("ready", () => source.ready(repository, review));
        },
      });
    if (review.phase === "open" && !awaitingRevision && !failedRevision) {
      actions.push({
        label: "Approve current revision",
        run: async () => {
          if (
            await confirm(
              `Approve PR #${review.number} at ${review.revision}? GitHub requires a reviewer other than the PR author.`,
              "Approve revision",
            )
          )
            await mutate("approve", () => source.approve(repository, review));
        },
      });
      if (review.approved && !review.changesRequested)
        actions.push({
          label: "Finalize artifact by merging PR",
          run: async () => {
            if (
              await confirm(
                `Merge the approved PR #${review.number} at ${review.revision} into ${review.baseBranch}?`,
                "Merge PR",
              )
            )
              await mutate("finalize", () =>
                source.finalize(repository, review),
              );
          },
        });
    }
    if (
      current &&
      !completion &&
      (review.phase === "open" || review.phase === "finalized")
    )
      actions.push({
        label: "Check review and complete step",
        description: step.completion.join(", "),
        run: async () => {
          await mutate("complete");
          void vscode.window.showInformationMessage(
            "Completion conditions met. The step is complete.",
          );
        },
      });
  }
  const selection = await vscode.window.showQuickPick(actions, {
    title: `${step.name} · PR #${review.number} · ${review.title}`,
    placeHolder: "Reopen this menu to refresh from GitHub.",
  });
  await selection?.run?.();

  async function readCurrent() {
    const now = await source.read(repository, reference);
    if (now.base !== review.base || now.baseBranch !== review.baseBranch)
      throw new Error(
        "The PR base changed. Reopen the review and check the current diff.",
      );
    return now;
  }

  async function mutate(
    action: Parameters<WorkflowRuns["reviewAction"]>[4],
    write?: () => Promise<void>,
  ) {
    await runs.reviewAction(
      (await fresh()).scope,
      step,
      review,
      readCurrent,
      action,
      write,
    );
  }

  async function postComment(line?: DiffLine) {
    const body = await vscode.window.showInputBox({
      title: line
        ? `Comment on ${line.path}:${line.line} (${line.side})`
        : "Add a PR review comment",
      prompt: "This comment will be posted to GitHub.",
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : "Enter a comment."),
    });
    if (!body?.trim()) return;
    if (
      await confirm(
        `Post this comment on PR #${review.number}?`,
        "Post comment",
      )
    )
      await mutate("comment", () =>
        source.comment(repository, review, body.trim(), line),
      );
  }

  async function viewFiles() {
    const files = await source.files(repository, review);
    const picked = await vscode.window.showQuickPick(
      files.map((file) => ({
        label: file.path,
        description: file.status,
        file,
      })),
      { title: `PR #${review.number} changed files` },
    );
    if (!picked) return;
    const { path, patch } = picked.file;
    await showPreview(
      `PR-${review.number}.diff`,
      patch
        ? `# ${path} · ${review.revision}\n${patch}\n`
        : `# ${path}\nGitHub did not return a text patch for this file. Open the PR on GitHub for full details.\n`,
    );
    if (!patch || !open || snapshot.busy) return;
    const anchors = diffLines(path, patch);
    if (!anchors.length) return;
    const target = await vscode.window.showQuickPick(
      anchors.map((line) => ({
        label: `${line.side} ${line.line}`,
        detail: line.text,
        line,
      })),
      { title: `Comment on a changed line in ${path} (optional)` },
    );
    if (target) await postComment(target.line);
  }

  async function viewComments() {
    const comments = await source.comments(repository, review);
    const content = comments
      .map(
        (comment) =>
          [comment.author, comment.status, comment.location]
            .filter(Boolean)
            .join(" · ") + `\n${comment.body}\n`,
      )
      .join("\n");
    await showPreview(
      `PR-${review.number}-comments.txt`,
      `PR #${review.number} · ${review.revision}\n\n${content || "No review comments."}\n`,
    );
  }

  async function requestCorrections() {
    if (step.execution.kind !== "skill") return;
    const profile = cliProfile(step.execution.ai);
    const extra = await vscode.window.showInputBox({
      title: `Request corrections for PR #${review.number}`,
      prompt: profile.contextAccess
        ? "Enter your instructions or choose GitHub feedback in the next step."
        : "Write your instructions. This profile cannot receive GitHub comment text.",
      ignoreFocusOut: true,
    });
    if (extra === undefined) return;
    const context: RevisionContext = { review, comments: [] };
    if (profile.contextAccess) {
      const comments = await source.comments(repository, review);
      const selected = await vscode.window.showQuickPick(
        comments
          .filter((comment) => comment.body.trim())
          .map((comment) => ({
            label: comment.author,
            description: comment.location ?? comment.status ?? comment.id,
            detail: comment.body
              .split(/\r?\n/)
              .find((line) => line.trim())
              ?.slice(0, 150),
            comment,
          })),
        {
          canPickMany: true,
          title: "Select review feedback to send (optional)",
          placeHolder: "Nothing is selected by default.",
        },
      );
      if (selected === undefined) return;
      context.comments = selected.map(({ comment }) => ({
        author: comment.author,
        body: comment.body,
        location: comment.location,
      }));
    }
    if (!extra.trim() && !context.comments.length)
      throw new Error(
        "Select review feedback or enter correction instructions.",
      );
    const instructions = { comments: [] };
    if (
      !(await reviewPreview(
        bound.scope,
        step,
        profile,
        instructions,
        extra,
        context,
      ))
    )
      return;
    const { scope, root } = await fresh();
    await runs.start(
      scope,
      step.id,
      stepConfig(step),
      profile,
      instructions,
      extra,
      {
        context,
        read: async () => {
          const now = await readCurrent();
          await assertReviewCheckout(root, now.headBranch, now.revision);
          return now;
        },
      },
    );
    void vscode.window.showInformationMessage(
      "Correction CLI started. Use Workflow Run to check its log. Publish the correction to the linked PR for re-review.",
    );
  }
}
