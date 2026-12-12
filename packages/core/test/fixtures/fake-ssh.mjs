import { spawn } from "node:child_process";

const remoteCommand = process.argv.at(-1);
const child = spawn(remoteCommand, { shell: true, stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 1));
