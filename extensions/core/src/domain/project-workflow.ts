export const completionConditions = [
  "approved",
  "artifact-confirmed",
  "succeeded",
  "result-verified",
] as const;

export type CompletionCondition = (typeof completionConditions)[number];
export type Execution =
  | { kind: "skill"; ai: string; skill: string }
  | { kind: "extension"; extension: string; ai?: string; skill?: string };

export interface WorkflowStep {
  id: string;
  name: string;
  execution: Execution;
  review: "human" | "none";
  completion: CompletionCondition[];
  artifacts?: string[];
}

export type ProjectWorkflow = WorkflowStep[];

export class InvalidWorkflow extends Error {}

function mapping(value: unknown, path: string, keys: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new InvalidWorkflow(`${path} must be a mapping.`);
  }
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some((key) => !keys.includes(key))) {
    throw new InvalidWorkflow(`${path} allows only: ${keys.join(", ")}.`);
  }
  return data;
}

function label(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim() || /[\r\n]/.test(value)) {
    throw new InvalidWorkflow(
      `${path} must be a non-empty, single-line string.`,
    );
  }
  return value.trim();
}

function execution(value: unknown, path: string): Execution {
  const data = mapping(value, path, ["kind", "ai", "skill", "extension"]);
  if (data.kind === "skill") {
    if (data.extension !== undefined) {
      throw new InvalidWorkflow(
        `${path}.extension is only allowed for extension steps.`,
      );
    }
    return {
      kind: "skill",
      ai: label(data.ai, `${path}.ai`),
      skill: label(data.skill, `${path}.skill`),
    };
  }
  if (data.kind !== "extension") {
    throw new InvalidWorkflow(`${path}.kind must be skill or extension.`);
  }
  const extension = label(data.extension, `${path}.extension`);
  if (!/^[a-z0-9-]+\.[a-z0-9-]+$/i.test(extension)) {
    throw new InvalidWorkflow(
      `${path}.extension must be a publisher.extension ID.`,
    );
  }
  const ai = data.ai === undefined ? undefined : label(data.ai, `${path}.ai`);
  const skill =
    data.skill === undefined ? undefined : label(data.skill, `${path}.skill`);
  if (skill && !ai)
    throw new InvalidWorkflow(`${path}.skill requires an ai value.`);
  return { kind: "extension", extension, ai, skill };
}

function isCompletionCondition(value: unknown): value is CompletionCondition {
  return completionConditions.some((condition) => condition === value);
}

function completion(
  value: unknown,
  path: string,
  review: WorkflowStep["review"],
) {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every(isCompletionCondition)
  ) {
    throw new InvalidWorkflow(
      `${path} must list one or more of: ${completionConditions.join(", ")}.`,
    );
  }
  if (new Set(value).size !== value.length) {
    throw new InvalidWorkflow(`${path} must not repeat conditions.`);
  }
  if (
    review === "none" &&
    (value.includes("approved") ||
      !value.includes("succeeded") ||
      !value.includes("result-verified"))
  ) {
    throw new InvalidWorkflow(
      `${path} for review: none requires succeeded and result-verified, without approved.`,
    );
  }
  return value;
}

function artifacts(value: unknown, path: string): string[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || !value.length) {
    throw new InvalidWorkflow(`${path} must be a non-empty list of files.`);
  }
  const files = value.map((item, index) =>
    label(item, `${path}[${index + 1}]`),
  );
  if (
    files.some(
      (file) =>
        /[:\\]/.test(file) ||
        file.includes("\0") ||
        file
          .split("/")
          .some((segment) => !segment || segment === "." || segment === ".."),
    )
  ) {
    throw new InvalidWorkflow(
      `${path} must contain relative paths inside the workspace.`,
    );
  }
  if (new Set(files).size !== files.length) {
    throw new InvalidWorkflow(`${path} must not repeat a file.`);
  }
  return files;
}

export function validateProjectWorkflow(value: unknown): ProjectWorkflow {
  const { steps } = mapping(value, "Project", ["steps"]);
  if (!Array.isArray(steps) || !steps.length) {
    throw new InvalidWorkflow("steps must be a non-empty list.");
  }

  const ids = new Set<string>();
  return steps.map((entry: unknown, index) => {
    const path = `steps[${index + 1}]`;
    const step = mapping(entry, path, [
      "id",
      "name",
      "execution",
      "review",
      "completion",
      "artifacts",
    ]);
    const id = label(step.id, `${path}.id`);
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) {
      throw new InvalidWorkflow(
        `${path}.id must use lowercase letters, digits, hyphens or underscores.`,
      );
    }
    if (ids.has(id)) throw new InvalidWorkflow(`${path}.id must be unique.`);
    ids.add(id);
    if (step.review !== "human" && step.review !== "none") {
      throw new InvalidWorkflow(`${path}.review must be human or none.`);
    }
    return {
      id,
      name: label(step.name, `${path}.name`),
      execution: execution(step.execution, `${path}.execution`),
      review: step.review,
      completion: completion(
        step.completion,
        `${path}.completion`,
        step.review,
      ),
      artifacts: artifacts(step.artifacts, `${path}.artifacts`),
    };
  });
}
