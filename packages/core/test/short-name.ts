import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";

export function shortNameOf(path: string): string {
  if (process.platform !== "win32") return basename(path);
  const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");
  const { stdout: short } = spawnSync(shell, ["/d", "/s", "/c", `"for %I in ("${path}") do @echo %~sI"`], { encoding: "utf8", windowsVerbatimArguments: true });
  return basename(short.trim());
}
