import { spawn } from "node:child_process";

const REMOTE_COMMAND = /^git-([a-z-]+) '(.*)'$/;
const matched = REMOTE_COMMAND.exec(process.argv.at(-1) ?? "");
if (!matched) {
  process.stderr.write(`fake ssh: cannot run ${process.argv.at(-1)}\n`);
  process.exit(1);
}
const [, subcommand, remotePath] = matched;
const localPath = remotePath.replace(/^\/([A-Za-z]:)/, "$1");
spawn("git", [subcommand, localPath], { stdio: "inherit" }).on("exit", (code) => process.exit(code ?? 1));
