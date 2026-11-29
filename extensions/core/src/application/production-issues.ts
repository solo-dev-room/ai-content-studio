import type {
  ProductionIssue,
  ProductionIssueDetails,
  ProjectRepository,
} from "../domain/production-issue";

export type IssueErrorCode =
  | "unsupported-workspace"
  | "untrusted-workspace"
  | "not-repository-root"
  | "git-unavailable"
  | "unsupported-remote"
  | "sign-in"
  | "forbidden"
  | "not-found"
  | "rate-limited"
  | "network"
  | "unexpected-response";

export class ProductionIssuesError extends Error {
  constructor(readonly code: IssueErrorCode) {
    super(code);
  }
}

export interface IssuePage {
  issues: ProductionIssue[];
  hasNext: boolean;
}

export interface IssueSource {
  list(
    repository: ProjectRepository,
    page: number,
    signal: AbortSignal,
  ): Promise<IssuePage>;
  details(
    repository: ProjectRepository,
    number: number,
    signal: AbortSignal,
  ): Promise<ProductionIssueDetails>;
}

export function createProductionIssues(
  resolveRepository: () => Promise<ProjectRepository>,
  source: IssueSource,
) {
  return {
    async list(page: number, signal: AbortSignal) {
      const repository = await resolveRepository();
      return { repository, ...(await source.list(repository, page, signal)) };
    },
    async details(
      repository: ProjectRepository,
      number: number,
      signal: AbortSignal,
    ) {
      const current = await resolveRepository();
      if (
        current.owner.toLowerCase() !== repository.owner.toLowerCase() ||
        current.name.toLowerCase() !== repository.name.toLowerCase()
      ) {
        throw new ProductionIssuesError("unsupported-remote");
      }
      return source.details(current, number, signal);
    },
  };
}

export type ProductionIssues = ReturnType<typeof createProductionIssues>;
