import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [stateDir, verb, ...rest] = process.argv.slice(2);
const runningDir = join(stateDir, "running");
mkdirSync(runningDir, { recursive: true });
appendFileSync(join(stateDir, "calls.jsonl"), JSON.stringify([verb, ...rest]) + "\n");

const VALUE_FLAGS = new Set(["--name", "--label", "--network", "--cpus", "--memory", "--pids-limit", "--cap-drop", "--security-opt", "--tmpfs", "--mount", "-w", "-e", "--user"]);

function startContainer(args) {
  const flags = {};
  const env = {};
  const mounts = [];
  const labels = [];
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) {
    const flag = args[i];
    if (VALUE_FLAGS.has(flag)) {
      if (flag === "-e") {
        const [key, value] = args[i + 1].split("=");
        env[key] = value;
      } else if (flag === "--mount") mounts.push(args[i + 1]);
      else if (flag === "--label") labels.push(args[i + 1]);
      else flags[flag] = args[i + 1];
      i += 2;
    } else i += 1;
  }
  const words = args.slice(i + 1);
  const work = mounts.find((m) => m.endsWith(",target=/work")) ?? "";
  const source = /source=([^,]+)/.exec(work)[1];
  const name = flags["--name"];
  const child = spawn(words[0], words.slice(1), { cwd: source, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, stdio: ["ignore", "inherit", "inherit"] });
  writeFileSync(join(runningDir, name), JSON.stringify({ pid: child.pid, labels }));
  child.on("error", (e) => {
    rmSync(join(runningDir, name), { force: true });
    process.stderr.write(`${e.message}\n`);
    process.exit(127);
  });
  child.on("exit", (code) => {
    rmSync(join(runningDir, name), { force: true });
    process.exit(code ?? 137);
  });
}

function removeContainer(name) {
  const file = join(runningDir, name);
  if (!existsSync(file)) return;
  const { pid } = JSON.parse(readFileSync(file, "utf8"));
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    process.stderr.write(`no process ${pid}\n`);
  }
  rmSync(file, { force: true });
}

if (verb === "version") process.exit(0);
else if (verb === "run") startContainer(rest);
else if (verb === "rm") removeContainer(rest.at(-1));
else if (verb === "ps") {
  const wanted = rest.at(-1).replace(/^label=/, "");
  const matches = (label) => label === wanted || (!wanted.includes("=") && label.startsWith(`${wanted}=`));
  const labelsOf = (n) => JSON.parse(readFileSync(join(runningDir, n), "utf8")).labels;
  const names = readdirSync(runningDir).filter((n) => labelsOf(n).some(matches));
  process.stdout.write(names.join("\n"));
} else process.exit(2);
