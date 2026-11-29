import { mkdtemp, open, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { logLimitBytes, sanitizedRunLog } from "./sanitized-run-log";

it("redacts known credentials across chunks and bounds the file on disk", async () => {
  const dir = await mkdtemp(join(tmpdir(), "acs-log-"));
  const path = join(dir, "test.log");
  try {
    const file = await open(path, "wx", 0o600);
    try {
      const writer = sanitizedRunLog(file, {
        TEST_API_KEY: "fake-secret-value",
      });
      await writer.drain(
        Readable.from([
          Buffer.from("stdout: fake-sec"),
          Buffer.from("ret-value\nAuthorization: Bearer test.token\n"),
          Buffer.from("github_pat_" + "x".repeat(20) + "\n"),
          Buffer.from("secret-line-" + "x".repeat(70_000) + "\n"),
        ]),
      );
      await writer.drain(
        Readable.from(
          Array.from({ length: 300 }, () =>
            Buffer.from("a".repeat(4096) + "\n"),
          ),
        ),
      );
    } finally {
      await file.close();
    }
    const content = await readFile(path, "utf8");
    expect(content).toContain("stdout: [REDACTED]");
    expect(content).toContain("Bearer [REDACTED]");
    expect(content).not.toMatch(
      /fake-secret-value|test\.token|github_pat_|secret-line/,
    );
    expect(content).toContain("additional CLI output discarded");
    expect((await stat(path)).size).toBeLessThanOrEqual(logLimitBytes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
