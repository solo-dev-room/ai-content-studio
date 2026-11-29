import { LineCounter, parseDocument } from "yaml";
import type { SettingsRead } from "../application/load-project-workflow";

export function parseProjectYaml(bytes: Uint8Array): SettingsRead {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { kind: "invalid", detail: "The file must be UTF-8." };
  }

  try {
    const lineCounter = new LineCounter();
    const doc = parseDocument(text, {
      lineCounter,
      prettyErrors: false,
      stringKeys: true,
      uniqueKeys: true,
    });
    const issue = doc.errors[0] ?? doc.warnings[0];
    if (issue) {
      const { line, col } = lineCounter.linePos(issue.pos[0]);
      return {
        kind: "invalid",
        detail: `YAML error (${issue.code}) at line ${line}, column ${col}.`,
      };
    }
    const value: unknown = doc.toJS({ maxAliasCount: 0 });
    return { kind: "parsed", value };
  } catch {
    return {
      kind: "invalid",
      detail: "Use a plain YAML document without aliases.",
    };
  }
}
