import type { Client } from "./client.js";
import { RequestError } from "./errors.js";
import { printable } from "./printable.js";
import type { SecretCommand } from "./secret-args.js";
import { isLoopbackServer } from "./token.js";
import type { StoredSecret } from "./types.js";

type Print = (text: string) => void;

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

function refuseInClear(server: string): void {
  if (server.startsWith("https:") || isLoopbackServer(server)) return;
  throw new RequestError(`${server} is not https, so the value would cross the network in clear. Nothing was sent. Use the server's https address, or run this on the server itself.`);
}

async function valueFor(name: string, readSecret: ((question: string) => Promise<string>) | undefined): Promise<string> {
  const value = await readSecret?.(`Value of ${name} (not shown): `).catch(() => "");
  if (!value) throw new RequestError("No value was given, so nothing was stored.");
  return value;
}

export async function secretCommand(client: Client, command: SecretCommand, print: Print, json: boolean, readSecret?: (question: string) => Promise<string>): Promise<void> {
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
  refuseInClear(client.server);
  const secret = await client.setSecret(command.secret, { ...command.settings, value: await valueFor(command.secret, readSecret) });
  print(json ? JSON.stringify({ secret }, null, 2) : `Stored.\n${describe(secret)}`);
}
