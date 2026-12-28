import { RequestError } from "./errors.js";
import { printable } from "./printable.js";
import type { TypedLines } from "./ask.js";
import type { Client } from "./client.js";
import type { ChatEvent, ChatSummary } from "./types.js";

export interface ChatIo {
  /** Asks one question; null when input has ended or the signal gave up on it. */
  ask?: (question: string, signal?: AbortSignal) => Promise<string | null>;
  /** Lines typed while no question was waiting. Without it, nothing can be said while the agent works. */
  typed?: TypedLines;
  /** A fresh signal for each turn, so Ctrl-C stops the turn and not the session. */
  turnSignal?: () => AbortSignal;
  /** Text with no newline added, for streamed answers. */
  write: (text: string) => void;
}

const HTTP_CONFLICT = 409;

export const CHAT_HELP = `Type a request. While it works, type more and it reads that before its next step.
Ctrl-C or /stop stops it. Other commands typed meanwhile run when it has finished. Commands:
  /mode plan|build    plan: read only; build: can edit and run
  /model <name>       switch model        /diff    what changed so far
  /undo               undo the last change
  /apply              merge the changes into the repository on the server
  /discard            throw the changes away      /compact   summarise older messages
  /clear              forget this conversation    /stop      stop what it is doing
  /chats              chats on the server (resume one with: annex chat --resume <id>)
  /exit               leave; with changes not applied yet, asks what to do with them
  /job [request]      hand this off to a queued job (your last message if no request)
  /job code [request] the same, as a coding job on this repository
  /learn [what]       have it offer what was just done as a skill, for you to approve
  /second-look on|off  have changed code looked at again before it says done
  /todo  /help  /exit`;

const short = (id: string) => id.slice(0, 8);

/** Finds a chat by its id or the start of it. */
export async function findChat(client: Client, given: string): Promise<ChatSummary> {
  const all = await client.chats();
  const hit = all.filter((c) => c.id.startsWith(given));
  if (hit.length === 1) return hit[0]!;
  throw new RequestError(hit.length ? `"${given}" matches ${hit.length} chats. Give more of the id.` : `No chat starts with "${given}". See /chats.`);
}

/** Windows writes one folder in several ways: git and Node differ on the slashes, and letter case does not count. */
const folderKey = (path: string): string => (/^([a-z]:|\\\\)/i.test(path) ? path.replace(/\\/g, "/").toLowerCase() : path);

/**
 * `annex chat`, and `annex code` with no request: an interactive chat with the agent on the server.
 * The conversation, its working copy and every approval live on the server, so the desktop app shows
 * and can continue the same chat. On a server on this machine it works on the folder it was started in.
 */
export async function chatSession(client: Client, opts: { repo?: string; model?: string; resume?: string; plan: boolean; folder?: string; project?: string; coding?: boolean }, print: (t: string) => void, io: ChatIo): Promise<void> {
  const label = opts.coding ? "annex code" : "annex chat";
  if (!io.ask) throw new RequestError(`${label} needs a terminal to talk in.${opts.coding ? ' To hand over a request instead, use: annex code "<request>"' : ""}`);
  const ask = io.ask;
  const where = opts.repo ?? (opts.project === undefined ? opts.folder : undefined);
  const inProject = opts.project === undefined ? {} : { project: opts.project };
  const here = (repo: string) => (opts.repo ? repo.split(/[\\/]/).pop() === opts.repo || repo === opts.repo : !opts.folder || `${folderKey(opts.folder)}/`.startsWith(`${folderKey(repo)}/`));
  let chat: ChatSummary;
  if (opts.resume) {
    const all = await client.chats();
    const found = opts.resume === "latest" ? all.find((c) => c.job === undefined && here(c.repo)) : await findChat(client, opts.resume);
    if (!found) print("No earlier chat found. Starting a new one.");
    chat = found ?? (await client.createChat({ repo: where, model: opts.model, mode: opts.plan ? "plan" : "build", ...inProject }));
    if (found && opts.model) await client.chatAction(found.id, "model", { model: opts.model });
    if (found && opts.plan) await client.chatAction(found.id, "mode", { mode: "plan" });
  } else {
    chat = await client.createChat({ repo: where, model: opts.model, mode: opts.plan ? "plan" : "build", ...inProject });
  }
  const view = await client.chat(chat.id);
  chat = view.chat;
  const agent = await client.agentName().catch(() => "agent");
  print(`${label}  ${chat.model ?? "(no model)"}  mode ${chat.mode}  chat ${short(chat.id)}`);
  print(chat.branch ? `repo ${chat.repo}  branch ${chat.branch}` : `folder ${chat.repo}  (not a git repository, so read only${opts.coding ? ". Run git init there to let it edit" : ""})`);
  print(chat.branch ? "Type /help for commands. Your files are not changed until you /apply.\n" : "Type /help for commands.\n");
  if (view.messages.length) {
    const last = view.messages.filter((m) => m.role !== "tool" && m.role !== "thinking").slice(-2);
    print(`Resumed "${chat.title}". Last messages:`);
    for (const m of last) print(`  ${m.role === "user" ? "you" : agent}: ${printable(m.text).split("\n")[0]!.slice(0, 120)}`);
    print("");
  }

  let seen = 0;
  // Catch up the counter so only new events are shown for each turn.
  {
    const cut = new AbortController();
    const stream = client.chatEvents(chat.id, 0, cut.signal);
    const timer = setTimeout(() => cut.abort(), 400);
    try {
      for await (const e of stream) seen = Math.max(seen, e.seq);
    } finally {
      clearTimeout(timer);
    }
  }

  /** What was typed while it worked and has to wait until it is done: commands, and messages that came too late. */
  const later: string[] = [];

  const turn = async (text: string): Promise<void> => {
    const signal = io.turnSignal?.() ?? new AbortController().signal;
    await client.chatSend(chat.id, text);
    let expected = 1;
    let said = 0;
    let sending: Promise<void> = Promise.resolve();
    const whileWorking = (typed: string) => {
      const more = typed.trim();
      if (!more) return;
      if (more === "/stop") return void client.chatAction(chat.id, "stop").catch(() => undefined);
      if (more.startsWith("/")) {
        later.push(more);
        return line(`(${more} runs when it has finished)`);
      }
      sending = sending.then(async () => {
        try {
          await client.chatSend(chat.id, more, true);
          expected++;
          line("(it reads that before its next step)");
        } catch (e) {
          if (e instanceof RequestError && e.status === HTTP_CONFLICT) later.push(more);
          else line(`Not sent: ${e instanceof Error ? e.message : String(e)}`);
        }
      });
    };
    const stop = new AbortController();
    let finished = false;
    const onAbort = () => (finished ? stop.abort() : void client.chatAction(chat.id, "stop").catch(() => undefined));
    signal.addEventListener("abort", onAbort, { once: true });
    let streamed = false;
    let atLineStart = true;
    const line = (t: string) => {
      if (!atLineStart) print("");
      atLineStart = true;
      print(t);
    };
    /** A message that arrived just after it finished has started it again, so there is more to show. */
    const goesOn = async () => {
      await sending;
      finished = true;
      return !signal.aborted && said < expected;
    };
    const stopListening = io.typed?.listen(whileWorking);
    try {
      for await (const { seq, event } of client.chatEvents(chat.id, seen, stop.signal)) {
        seen = Math.max(seen, seq);
        const e: ChatEvent = event;
        if (e.type === "user") {
          said++;
          finished = false;
        }
        else if (e.type === "text") {
          streamed = true;
          io.write(printable(e.delta));
          atLineStart = e.delta.endsWith("\n");
        } else if (e.type === "step") {
          line(`${e.ok ? "ok  " : "FAIL"} ${printable(e.call)}${e.output.trim() ? `\n${printable(e.output.trim()).split("\n").map((l) => `    ${l}`).join("\n")}` : ""}`);
        } else if (e.type === "approval") {
          line(`approval needed: ${printable(e.command)}\n  ${printable(e.reason)}`);
          const a = ((await ask("  Allow? [y]es once, [a]lways for this one, [n]o: ", signal)) ?? "n").trim().toLowerCase();
          const decision = a === "a" || a === "always" ? "always" : a === "y" || a === "yes" ? "once" : "deny";
          if (signal.aborted) continue;
          await client.chatAnswer(chat.id, e.id, decision).catch((err) => print(`Could not send your answer: ${err instanceof Error ? err.message : String(err)}`));
        } else if (e.type === "handoff") line(`handed off to job ${short(e.task)} (follow it with: annex watch ${short(e.task)})`);
        else if (e.type === "compact") line(`(older messages summarised: ~${e.before} to ~${e.after} tokens)`);
        else if (e.type === "secret") line(`used the secret ${printable(e.name)}: ${printable(e.use)}`);
        else if (e.type === "notice") line(`(${printable(e.text)})`);
        else if (e.type === "changes") {
          if (e.files.length) line(`changed: ${e.files.join(", ")}`);
        } else if (e.type === "error") {
          line(`error: ${printable(e.message)}`);
          if (await goesOn()) continue;
          break;
        } else if (e.type === "done") {
          if (!streamed && e.summary) line(printable(e.summary));
          else if (!atLineStart) line("");
          if (e.stopReason === "max_turns") print('(stopped after many steps. Say "continue" to go on.)');
          if (e.stopReason === "stopped") print("(stopped)");
          if (e.stopReason === "stuck") print("(stopped: it kept repeating the same step)");
          if (e.checks) {
            const command = printable(e.checks.command ?? "");
            print(
              e.checks.state === "passed" ? `Checked: ${command} passed.`
              : e.checks.state === "failed" ? `Not passing: ${command} failed.`
              : e.checks.state === "unknown" ? `Not known: ${command} ${e.checks.was === "passed" ? "passed" : "failed"}, but ${printable(e.checks.after ?? "")} ran after it and may have changed the code.`
              : "No check was run after the last change.",
            );
          }
          streamed = false;
          if (await goesOn()) continue;
          break;
        }
      }
    } finally {
      stopListening?.();
      stop.abort();
      signal.removeEventListener("abort", onAbort);
      await sending;
    }
  };

  const changes = () => client.chatAction<{ files: string[]; patch: string; proof?: { ask: boolean; lines: string[] } | null }>(chat.id, "diff", undefined, "GET");
  const showProof = (proof: { lines: string[] } | null | undefined) => proof?.lines.forEach((l) => print(printable(l)));

  const showDiff = async () => {
    const d = await changes();
    showProof(d.proof);
    print(d.files.length ? `${d.files.join("\n")}\n\n${printable(d.patch)}` : "No changes yet.");
  };

  const command = async (text: string): Promise<boolean> => {
    const [name, ...rest] = text.slice(1).split(/\s+/);
    const arg = rest.join(" ").trim();
    switch (name) {
      case "exit":
      case "quit":
        return true;
      case "help":
        print(CHAT_HELP);
        return false;
      case "mode": {
        if (arg !== "plan" && arg !== "build" && arg !== "auto") return print("Use /mode plan, /mode build (you approve) or /mode auto."), false;
        await client.chatAction(chat.id, "mode", { mode: arg });
        print(`mode: ${arg}${arg === "plan" ? " (read only)" : ""}`);
        return false;
      }
      case "model": {
        if (!arg) return print((await client.chat(chat.id)).chat.model ?? "none"), false;
        await client.chatAction(chat.id, "model", { model: arg });
        print(`model: ${arg}`);
        return false;
      }
      case "diff":
        await showDiff();
        return false;
      case "undo":
        await client.chatAction(chat.id, "undo");
        print("Undone.");
        return false;
      case "apply": {
        const { proof } = await changes();
        showProof(proof);
        if (proof?.ask && !/^y(es)?$/i.test(((await ask("Apply anyway? [y]es, [n]o: ")) ?? "n").trim())) {
          print("Not applied. The changes are kept.");
          return false;
        }
        const r = await client.chatAction<{ merged: boolean }>(chat.id, "apply");
        print(r.merged ? `Applied. The changes were merged into ${chat.repo}.` : "Nothing to apply.");
        return false;
      }
      case "discard":
        await client.chatAction(chat.id, "discard");
        print("Discarded. Fresh working copy.");
        return false;
      case "compact": {
        const r = await client.chatAction<{ before: number; after: number; nothing?: boolean }>(chat.id, "compact");
        print(r.nothing ? "Nothing to summarise yet." : `summarised: ~${r.before} to ~${r.after} tokens`);
        return false;
      }
      case "clear":
        await client.chatAction(chat.id, "clear");
        print("Conversation cleared (your changes stay).");
        return false;
      case "stop":
        await client.chatAction(chat.id, "stop").then(() => print("Stopping."), (e) => print(e instanceof Error ? e.message : String(e)));
        return false;
      case "learn":
        await turn(text);
        return false;
      case "second-look": {
        if (arg && arg !== "on" && arg !== "off") return print("Use /second-look on or /second-look off."), false;
        print(`second look at code changes: ${(await client.secondLook(arg ? arg === "on" : undefined)) ? "on" : "off"}`);
        return false;
      }
      case "todo": {
        const todos = (await client.chat(chat.id)).chat.todos;
        print(todos.length ? todos.map((t) => `  [${t.status === "done" ? "x" : t.status === "doing" ? "~" : " "}] ${t.text}`).join("\n") : "(no steps listed)");
        return false;
      }
      case "job": {
        const code = arg === "code" || arg.startsWith("code ");
        const request = (code ? arg.slice("code".length) : arg).trim();
        const r = await client.chatAction<{ task: string }>(chat.id, "handoff", { ...(request ? { request } : {}), code });
        print(`Handed off to job ${short(r.task)}. Follow it with: annex watch ${short(r.task)}`);
        return false;
      }
      case "chats": {
        const all = (await client.chats()).filter((c) => c.job === undefined);
        print(all.length ? all.map((c) => `${short(c.id)}${c.id === chat.id ? " (this one)" : ""}  ${c.updated.slice(0, 16).replace("T", " ")}  ${c.model ?? "-"}  ${c.title}`).join("\n") : "No chats.");
        return false;
      }
      default:
        print(`Unknown command /${name}. Try /help.`);
        return false;
    }
  };

  /** Changes not applied yet are not left behind unseen: apply them, keep them for later, or discard them. */
  const leave = async (): Promise<void> => {
    if (!chat.branch) return;
    let d: Awaited<ReturnType<typeof changes>>;
    try {
      d = await changes();
      chat = (await client.chat(chat.id)).chat;
    } catch (e) {
      return print(`Could not check for changes not applied yet: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!d.files.length) return;
    print(`Changes not applied yet:\n${d.files.map((f) => `  ${f}`).join("\n")}`);
    showProof(d.proof);
    const a = ((await ask(`[a]pply them to ${chat.repo}, [k]eep them for later, or [x] discard? `)) ?? "k").trim().toLowerCase();
    try {
      if (a === "a" || a === "apply") {
        const r = await client.chatAction<{ merged: boolean }>(chat.id, "apply");
        print(r.merged ? `Applied to ${chat.repo}.` : "Nothing to apply.");
      } else if (a === "x" || a === "discard") {
        await client.chatAction(chat.id, "discard");
        print("Discarded.");
      } else print(`Kept on ${chat.branch}. /apply them when you come back.`);
    } catch (e) {
      print(`${e instanceof Error ? e.message : String(e)}\nKept on ${chat.branch}.`);
    }
  };

  for (;;) {
    const waiting = later.shift() ?? io.typed?.next();
    if (waiting !== undefined) print(`you> ${printable(waiting)}`);
    const line = waiting ?? (await ask("you> "));
    if (line === null) break;
    const text = line.trim();
    if (!text) continue;
    try {
      if (text.startsWith("/")) {
        if (await command(text)) break;
      } else await turn(text);
    } catch (e) {
      print(e instanceof RequestError ? e.message : `error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  await leave();
  print(`Chat ${short(chat.id)} is saved on the server. Continue it with: ${label} --resume ${short(chat.id)}`);
}
