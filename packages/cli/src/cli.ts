import { parseInvocation, USAGE, type Command } from "./args.js";
import { Client, type FetchFn } from "./client.js";
import { RequestError, UsageError } from "./errors.js";
import { defaultServiceHost, installService, uninstallService, type ServiceHost } from "./install.js";
import { printable } from "./printable.js";
import { renderEvent, renderList, renderTokens, renderOutcome, renderTask, shortId } from "./render.js";
import { readTextFileIfPresent, resolveToken, sendsTokenInClear, type ReadTextFile } from "./token.js";
import type { Task } from "./types.js";
import { watchTask, type WatchOptions } from "./watch.js";

export const EXIT_OK = 0;
export const EXIT_REQUEST_FAILED = 1;
export const EXIT_USAGE = 2;

export interface Io {
  env: Record<string, string | undefined>;
  out: (text: string) => void;
  err: (text: string) => void;
  fetch?: FetchFn;
  cwd?: string;
  readTextFile?: ReadTextFile;
  reconnectDelayMs?: number;
  serviceHost?: ServiceHost;
}

type Print = (text: string) => void;

const wasOnlyRevision = (task: Task) => task.status === "awaiting_approval";

const stoppedLabel = (task: Task) => (wasOnlyRevision(task) ? `${shortId(task.id)} (revision only, earlier answer kept)` : shortId(task.id));

async function follow(client: Client, id: string, json: boolean, print: Print, options: WatchOptions): Promise<void> {
  const task = await watchTask(client, id, (event) => print(json ? JSON.stringify(event) : renderEvent(event)), options);
  if (!json) renderOutcome(task).forEach(print);
}

async function execute(command: Command, client: Client, json: boolean, print: Print, watchOptions: WatchOptions): Promise<void> {
  const printTask = (task: Task, text: string) => print(json ? JSON.stringify(task, null, 2) : text);
  switch (command.name) {
    case "help":
      print(USAGE);
      return;
    case "start": {
      const task = await client.start(command.request);
      if (command.watch) {
        print(json ? JSON.stringify({ taskId: task.id }) : `Started task ${task.id}`);
        await follow(client, task.id, json, print, { ...watchOptions, idleSeconds: command.idleSeconds });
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
      await follow(client, await client.resolveId(command.id), json, print, { ...watchOptions, idleSeconds: command.idleSeconds });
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
      printTask(task, wasOnlyRevision(task) ? `Stopped the revision of task ${shortId(task.id)}. Its earlier answer still waits for your approval.` : `Stopped task ${shortId(task.id)}`);
      return;
    }
    case "tokenInfo": {
      const { ownerTokenFile } = await client.tokens();
      print(json ? JSON.stringify({ ownerTokenFile }) : `The owner token is stored in ${ownerTokenFile}`);
      return;
    }
    case "tokenNew": {
      const made = await client.createToken(command.tokenName);
      print(json ? JSON.stringify(made, null, 2) : `Made token "${made.name}". It is shown only now, copy it:\n${made.token}`);
      return;
    }
    case "tokenList": {
      const { tokens } = await client.tokens();
      const text = tokens.length ? renderTokens(tokens) : 'No named tokens. Make one with "annex token new <name>".';
      print(json ? JSON.stringify({ tokens }, null, 2) : text);
      return;
    }
    case "tokenRevoke": {
      await client.revokeToken(command.tokenName);
      print(json ? JSON.stringify({ revoked: command.tokenName }) : `Revoked token "${command.tokenName}"`);
      return;
    }
    case "stopAll": {
      const stopped = await client.stopAll();
      const text = stopped.length
        ? `Stopped ${stopped.length} ${stopped.length === 1 ? "task" : "tasks"}: ${stopped.map(stoppedLabel).join(", ")}`
        : "No tasks were running.";
      print(json ? JSON.stringify({ stopped }, null, 2) : text);
      return;
    }
  }
}

export async function run(argv: string[], io: Io): Promise<number> {
  try {
    const { command, server, token: flag, json } = parseInvocation(argv, io.env);
    if (command.name === "install" || command.name === "uninstall") {
      const host = io.serviceHost ?? defaultServiceHost(io.env, io.cwd ?? process.cwd());
      const lines = command.name === "install" ? await installService(host, command) : await uninstallService(host);
      const print = json ? () => undefined : (text: string) => io.out(printable(text));
      lines.forEach(print);
      if (json) io.out(JSON.stringify({ [command.name]: lines }, null, 2));
      return EXIT_OK;
    }
    const token = resolveToken({ flag, env: io.env, server, cwd: io.cwd ?? process.cwd(), readTextFile: io.readTextFile ?? readTextFileIfPresent });
    if (token !== undefined && sendsTokenInClear(server)) {
      io.err(printable(`annex: warning: the token goes to ${new URL(server).host} over plain http, so anyone on the network can read it. Use https for a server that is not on this machine.`));
    }
    const out = json ? io.out : (text: string) => io.out(printable(text));
    await execute(command, new Client(server, io.fetch, token), json, out, { reconnectDelayMs: io.reconnectDelayMs });
    return EXIT_OK;
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(printable(`annex: ${e.message}\nRun "annex --help" for usage.`));
      return EXIT_USAGE;
    }
    io.err(printable(`annex: ${e instanceof RequestError ? e.message : `unexpected error: ${e instanceof Error ? e.message : String(e)}`}`));
    return EXIT_REQUEST_FAILED;
  }
}
