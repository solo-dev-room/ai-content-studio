import type { FileHandle } from "node:fs/promises";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";

export const logLimitBytes = 1024 * 1024;
const lineLimit = 64 * 1024;
const truncated = "[Log limit reached; additional CLI output discarded.]\n";

export function sanitizedRunLog(log: FileHandle, env: NodeJS.ProcessEnv) {
  const secrets = [
    ...new Set(
      Object.entries(env).flatMap(([key, value]) =>
        /TOKEN|API_?KEY|SECRET|PASSWORD|CREDENTIAL/i.test(key) && value
          ? value.split(/\r?\n/).filter((item) => item.length >= 8)
          : [],
      ),
    ),
  ].sort((a, b) => b.length - a.length);
  let size = 0;
  let limited = false;
  let writes = Promise.resolve();

  function writeLine(raw: string) {
    if (limited) return writes;
    let line = stripVTControlCharacters(raw);
    for (const secret of secrets) line = line.replaceAll(secret, "[REDACTED]");
    line = line
      .replace(
        /\b(?:github_pat_|gh[pousr]_|sk-)[A-Za-z0-9_-]{12,}/g,
        "[REDACTED]",
      )
      .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[REDACTED]@")
      .replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
      .replace(
        /((?:["']?(?:api[_-]?key|access[_-]?token|token|password|secret)["']?)\s*[:=]\s*["']?)[^\s"',;]+/gi,
        "$1[REDACTED]",
      );
    let output = line + "\n";
    if (
      size + Buffer.byteLength(output) >
      logLimitBytes - Buffer.byteLength(truncated)
    ) {
      limited = true;
      output = truncated;
    }
    size += Buffer.byteLength(output);
    writes = writes.then(async () => {
      await log.write(output);
    });
    return writes;
  }

  async function drain(source: Readable) {
    const decoder = new StringDecoder("utf8");
    let pending = "";
    let discard = false;
    function append(part: string) {
      if (discard) return;
      if (pending.length + part.length > lineLimit) {
        pending = "";
        discard = true;
      } else pending += part;
    }
    async function accept(text: string) {
      const lines = text.split("\n");
      for (let index = 0; index < lines.length - 1; index++) {
        append(lines[index]);
        await writeLine(
          discard ? "[Overlong output line discarded.]" : pending,
        );
        discard = false;
        pending = "";
      }
      append(lines.at(-1) ?? "");
    }
    for await (const chunk of source) {
      if (!limited) await accept(decoder.write(chunk));
    }
    if (!limited) {
      await accept(decoder.end());
      if (discard || pending)
        await writeLine(
          discard ? "[Overlong output line discarded.]" : pending,
        );
    }
  }
  return { drain, writeLine };
}
