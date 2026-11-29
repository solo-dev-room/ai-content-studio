import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const artifacts = resolve("artifacts");
await mkdir(artifacts, { recursive: true });
const staging = await mkdtemp(join(tmpdir(), "ai-content-studio-package-"));
try {
  for (const extension of ["core", "activation-probe"]) {
    const target = join(staging, extension);
    await mkdir(target);
    await Promise.all([
      cp(`extensions/${extension}/package.json`, join(target, "package.json")),
      cp(`extensions/${extension}/dist`, join(target, "dist"), {
        recursive: true,
      }),
      cp("LICENSE", join(target, "LICENSE")),
      ...(extension === "core"
        ? [
            cp(
              "extensions/core/node_modules/yaml/LICENSE",
              join(target, "yaml-LICENSE.txt"),
            ),
          ]
        : []),
    ]);
    execFileSync(
      "vsce",
      [
        "package",
        "--no-dependencies",
        "--out",
        join(artifacts, `${extension}.vsix`),
      ],
      {
        cwd: target,
        stdio: "inherit",
      },
    );
  }
} finally {
  await rm(staging, { recursive: true, force: true });
}
