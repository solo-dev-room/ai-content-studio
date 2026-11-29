import { open } from "node:fs/promises";

export async function readWorkflowRunLog(path: string) {
  let file;
  try {
    file = await open(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return "The run has not produced a log file.";
    throw error;
  }
  try {
    const { size } = await file.stat();
    const start = Math.max(0, size - 256 * 1024);
    const data = Buffer.alloc(size - start);
    const { bytesRead } = await file.read(data, 0, data.length, start);
    const header = start ? "Showing the final 256 KiB. " : "";
    return `${header}Local log: ${path}\n\n${data.toString("utf8", 0, bytesRead)}`;
  } finally {
    await file.close();
  }
}
