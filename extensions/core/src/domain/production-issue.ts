export interface ProjectRepository {
  owner: string;
  name: string;
}

export interface ProductionIssue {
  number: number;
  title: string;
  state: "open" | "closed";
}

export interface IssueComment {
  author: string;
  updatedAt: string;
  body: string;
}

export interface ProductionIssueDetails extends ProductionIssue {
  author: string;
  updatedAt: string;
  body: string;
  comments: IssueComment[];
}
