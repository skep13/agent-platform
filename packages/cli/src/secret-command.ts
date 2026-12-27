import type { Client } from "./client.js";
import { RequestError } from "./errors.js";
import { printable } from "./printable.js";
import type { RunningChoice, SecretCommand, WhatRuns } from "./secret-args.js";
import { isLoopbackServer } from "./token.js";
import type { RepairedList, RunningCommand, StoredSecret } from "./types.js";

type Print = (text: string) => void;
type Ask = (question: string) => Promise<string>;

export const LIMITS = "Two things stay outside the protection: Podman can see your home folder, and a project file that is a hard link to a file elsewhere is that same file, so a change to one changes both.";

const mayUse = ({ projects, jobs }: StoredSecret): string => {
  const parts = [...(projects.length ? [`projects ${projects.join(", ")}`] : []), ...(jobs.length ? [`jobs ${jobs.join(", ")}`] : [])];
  return parts.join(" and ") || "nobody yet (give --projects or --jobs)";
};

function describe(secret: StoredSecret): string {
  const lines = [
    ...(secret.hosts.length ? [`sent to   ${secret.hosts.join(", ")} as ${secret.header}`] : []),
    ...(secret.programs.length ? [`handed to ${secret.programs.join(", ")} as ${secret.env}`] : []),
    `used by   ${mayUse(secret)}${secret.tokens ? ", named tokens too" : ""}`,
    ...(secret.changed ?? []).map(({ program, path, what }) => `CHANGED   ${program}: ${what} (${path}). It gets nothing until you look at it and store the secret again`),
  ];
  return printable([secret.name, ...lines.map((line) => `  ${line}`)].join("\n"));
}

export function refuseInClear(server: string): void {
  if (server.startsWith("https:") || isLoopbackServer(server)) return;
  throw new RequestError(`${server} is not https, so the value would cross the network in clear. Nothing was sent. Use the server's https address, or run this on the server itself.`);
}

async function valueFor(name: string, readSecret: ((question: string) => Promise<string>) | undefined): Promise<string> {
  const value = await readSecret?.(`Value of ${name} (not shown): `).catch(() => "");
  if (!value) throw new RequestError("No value was given, so nothing was stored.");
  return value;
}

const named = (running: RunningCommand[]): string => printable(running.map(({ what, since }) => `  ${what}, since ${since}`).join("\n"));

async function whatToDoWith(running: RunningCommand[], given: WhatRuns | undefined, ask: Ask | undefined, print: Print): Promise<RunningChoice> {
  if (!running.length) return {};
  const keepThese: RunningChoice = { keepRunning: running.map(({ id }) => id) };
  if (given !== undefined) return given === "stop" ? { stopRunning: true } : keepThese;
  const list = `These programs started before a secret was stored and could read it:\n${named(running)}`;
  if (!ask) throw new RequestError(`${list}\nNothing was stored. Add --stop-running to stop them, or --keep-running to let them go on.`);
  print(list);
  const answer = (await ask("Stop them, or let them go on knowing that? [s]top, [k]eep, anything else stores nothing: ").catch(() => "")).trim().toLowerCase();
  if (answer === "s" || answer === "stop") return { stopRunning: true };
  if (answer === "k" || answer === "keep") return keepThese;
  throw new RequestError("Nothing was stored, and nothing was stopped.");
}

async function store(client: Client, name: string, settings: Parameters<Client["setSecret"]>[1]): Promise<StoredSecret> {
  try {
    return await client.setSecret(name, settings);
  } catch (e) {
    if (!(e instanceof RequestError) || e.status !== 409) throw e;
    const { running = [] } = await client.secrets();
    const started = running.filter(({ id }) => !settings.keepRunning?.includes(id));
    if (!started.length) throw e;
    throw new RequestError(`Another program started meanwhile and could read the secret:\n${named(started)}\nNothing was stored. Run the command again.`, e.status);
  }
}

function whatWasRepaired({ stores, setAside, stillDamaged = [] }: RepairedList): string {
  const outcome = stillDamaged.length ? "The list still cannot be read, so no command of an agent runs." : "The list can be read again.";
  const kept = stores.length ? `${outcome} It names:\n${stores.map((store) => `  ${store}`).join("\n")}` : `${outcome} It names no store.`;
  const stuck = stillDamaged.length ? `\nThis could not be read or moved. It may belong to another account. Delete it as that account or as root, then run this again:\n${stillDamaged.map((entry) => `  ${entry}`).join("\n")}` : "";
  const lost = setAside.length ? `\nThis could not be read and was set aside:\n${setAside.map((path) => `  ${path}`).join("\n")}\nA store that only it named is NOT hidden from agents now. Before an agent works again, start every other core that keeps secrets once: it puts its store back on the list.` : "";
  return printable(`${kept}${stuck}${lost}`);
}

export async function secretCommand(client: Client, command: SecretCommand, print: Print, json: boolean, readSecret?: Ask, ask?: Ask): Promise<void> {
  if (command.name === "secrets") {
    const listed = await client.secrets();
    if (json) return print(JSON.stringify(listed, null, 2));
    if (listed.problem) print(printable(listed.problem));
    return print(listed.secrets.length ? listed.secrets.map(describe).join("\n") : "No secrets are stored.");
  }
  if (command.name === "secretRemove") {
    await client.removeSecret(command.secret);
    return print(json ? JSON.stringify({ removed: command.secret }) : `Removed ${command.secret}. If it may have been seen anywhere, also revoke it where it was made.`);
  }
  if (command.name === "secretRepair") {
    const repaired = await client.repairStoreList();
    return print(json ? JSON.stringify(repaired, null, 2) : whatWasRepaired(repaired));
  }
  refuseInClear(client.server);
  print(json ? JSON.stringify({ warning: LIMITS }) : LIMITS);
  const { running = [] } = await client.secrets();
  const choice = await whatToDoWith(running, command.running, ask, print);
  const secret = await store(client, command.secret, { ...command.settings, ...choice, value: await valueFor(command.secret, readSecret) });
  print(json ? JSON.stringify({ secret }, null, 2) : `Stored.\n${describe(secret)}`);
}
