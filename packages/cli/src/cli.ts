import { parseInvocation, USAGE, type Command } from "./args.js";
import { Client, type FetchFn } from "./client.js";
import { RequestError, UsageError } from "./errors.js";
import { renderEvent, renderList, renderOutcome, renderTask, shortId } from "./render.js";
import type { Task } from "./types.js";
import { watchTask } from "./watch.js";

export const EXIT_OK = 0;
export const EXIT_REQUEST_FAILED = 1;
export const EXIT_USAGE = 2;

export interface Io {
  env: Record<string, string | undefined>;
  out: (text: string) => void;
  err: (text: string) => void;
  fetch?: FetchFn;
}

type Print = (text: string) => void;

async function follow(client: Client, id: string, json: boolean, print: Print): Promise<void> {
  const task = await watchTask(client, id, (event) => print(json ? JSON.stringify(event) : renderEvent(event)));
  if (!json) renderOutcome(task).forEach(print);
}

async function execute(command: Command, client: Client, json: boolean, print: Print): Promise<void> {
  const printTask = (task: Task, text: string) => print(json ? JSON.stringify(task, null, 2) : text);
  switch (command.name) {
    case "help":
      print(USAGE);
      return;
    case "start": {
      const task = await client.start(command.request);
      if (command.watch) {
        if (!json) print(`Started task ${task.id}`);
        await follow(client, task.id, json, print);
        return;
      }
      printTask(task, `Started task ${task.id}`);
      return;
    }
    case "list": {
      const tasks = await client.tasks();
      print(json ? JSON.stringify({ tasks }, null, 2) : renderList(tasks));
      return;
    }
    case "show": {
      const task = await client.task(await client.resolveId(command.id));
      printTask(task, renderTask(task));
      return;
    }
    case "watch":
      await follow(client, await client.resolveId(command.id), json, print);
      return;
    case "approve": {
      const task = await client.approve(await client.resolveId(command.id));
      printTask(task, `Approved task ${shortId(task.id)}`);
      return;
    }
    case "message": {
      const task = await client.message(await client.resolveId(command.id), command.note);
      printTask(task, `Sent your note to task ${shortId(task.id)}. It is revising its answer. Follow it with "annex watch ${shortId(task.id)}".`);
      return;
    }
    case "stop": {
      const task = await client.stop(await client.resolveId(command.id));
      printTask(task, `Stopped task ${shortId(task.id)}`);
      return;
    }
    case "stopAll": {
      const stopped = await client.stopAll();
      const text = stopped.length
        ? `Stopped ${stopped.length} ${stopped.length === 1 ? "task" : "tasks"}: ${stopped.map((t) => shortId(t.id)).join(", ")}`
        : "No tasks were running.";
      print(json ? JSON.stringify({ stopped }, null, 2) : text);
      return;
    }
  }
}

export async function run(argv: string[], io: Io): Promise<number> {
  try {
    const { command, server, json } = parseInvocation(argv, io.env);
    await execute(command, new Client(server, io.fetch), json, io.out);
    return EXIT_OK;
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`annex: ${e.message}\nRun "annex --help" for usage.`);
      return EXIT_USAGE;
    }
    io.err(`annex: ${e instanceof RequestError ? e.message : `unexpected error: ${e instanceof Error ? e.message : String(e)}`}`);
    return EXIT_REQUEST_FAILED;
  }
}
