import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileTasks, TASKS_FILE } from "../src/task-storage.js";
import type { Task } from "../src/tasks.js";

const SHORT_LOOK_MS = 400;
const LONG_LOOK_MS = 60_000;
const task = { id: "one" } as Task;
let folder = "";
const endings: (() => Promise<void>)[] = [];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "annex-replace-"));
});
afterEach(async () => {
  for (const end of endings.splice(0)) await end();
  rmSync(folder, { recursive: true, force: true });
});

async function holdOpen(path: string, ms: number): Promise<void> {
  const script = `$held = [IO.File]::Open($env:HELD_FILE, 'Open', 'Read', 'Read'); 'held'; [Threading.Thread]::Sleep(${ms}); $held.Close()`;
  const holder = spawn("powershell.exe", ["-NoProfile", "-Command", script], { env: { ...process.env, HELD_FILE: path }, stdio: ["ignore", "pipe", "inherit"] });
  const ended = new Promise<void>((resolve) => holder.once("exit", () => resolve()));
  endings.push(async () => {
    holder.kill();
    await ended;
  });
  await new Promise<void>((resolve, reject) => {
    holder.stdout.once("data", () => resolve());
    holder.once("error", reject);
    holder.once("exit", () => reject(new Error("the file was never held")));
  });
}

describe.runIf(process.platform === "win32")("saving over a file that another program has open", () => {
  it("waits until a short look is over", async () => {
    const file = join(folder, TASKS_FILE);
    writeFileSync(file, "[]");
    await holdOpen(file, SHORT_LOOK_MS);
    new FileTasks(folder).save(task, () => [task]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([task]);
  });

  it("gives up on a long one, says why, and leaves the file as it was", async () => {
    const file = join(folder, TASKS_FILE);
    writeFileSync(file, "[]");
    await holdOpen(file, LONG_LOOK_MS);
    expect(() => new FileTasks(folder).save(task, () => [task])).toThrow(/EPERM|EACCES|EBUSY/);
    expect(readFileSync(file, "utf8")).toBe("[]");
  });
});
