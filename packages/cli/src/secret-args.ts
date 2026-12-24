import { UsageError } from "./errors.js";

export interface SecretSettings {
  hosts?: string[];
  header?: string;
  programs?: string[];
  env?: string;
  projects?: string[];
  jobs?: string[];
  tokens?: boolean;
  trustPrograms?: boolean;
}

export interface RunningChoice {
  stopRunning?: boolean;
  keepRunning?: string[];
}

export type WhatRuns = "stop" | "keep";

export interface SecretFlags {
  hosts?: string;
  header?: string;
  programs?: string;
  env?: string;
  projects?: string;
  jobs?: string;
  tokens?: boolean;
  "trust-programs"?: boolean;
  "stop-running"?: boolean;
  "keep-running"?: boolean;
}

export type SecretCommand = { name: "secrets" } | { name: "secretSet"; secret: string; settings: SecretSettings; running?: WhatRuns } | { name: "secretRemove"; secret: string } | { name: "secretRepair" };

export const SECRET_USAGE = `  secrets                       List stored secrets and who may use them, never a value
  secret set <name> [secret options]
                                Store a secret an agent can use but never see (owner
                                token only). Asks for the value without showing it, or
                                reads it from a pipe. To change who may use one, give
                                all its options and the value again
  secret remove <name>          Remove a stored secret
  secret repair                 Rebuild the list of secret stores when it cannot be read
Secret options (lists are separated by commas):
  --hosts <hosts>       Where it may be sent, over https only: api.example.com
  --header <line>       The header that carries it
                        (default "Authorization: Bearer {secret}")
  --programs <names>    Programs that may be handed it, in the variable --env
  --env <NAME>          The environment variable those programs read
  --projects <ids>      Projects whose chats and tasks may use it
  --jobs <ids>          Single chats, tasks or scheduled jobs that may use it
  --tokens              Also where a named token took part (default: never)
  --trust-programs      You know the listed programs print no environment, change no
                        text for an agent and start no other program
  --stop-running        Stop the programs that already run and could read the secret
  --keep-running        Let them go on, knowing that they could read it
                        (without either you are asked, in a terminal)`;

const FLAG_NAMES: (keyof SecretFlags)[] = ["hosts", "header", "programs", "env", "projects", "jobs", "tokens", "trust-programs", "stop-running", "keep-running"];

export function secretFlagsGiven(flags: SecretFlags): string[] {
  return FLAG_NAMES.filter((name) => flags[name] !== undefined).map((name) => `--${name}`);
}

function listOf(value: string | undefined, flag: string): string[] | undefined {
  if (value === undefined) return undefined;
  const items = value.split(",").map((item) => item.trim()).filter(Boolean);
  if (!items.length) throw new UsageError(`${flag} needs at least one name`);
  return items;
}

function settingsFrom(flags: SecretFlags): SecretSettings {
  const { header, env, tokens, "trust-programs": trustPrograms } = flags;
  const lists = (["hosts", "programs", "projects", "jobs"] as const).flatMap((name) => {
    const items = listOf(flags[name], `--${name}`);
    return items ? [[name, items] as const] : [];
  });
  return { ...Object.fromEntries(lists), ...(header === undefined ? {} : { header }), ...(env === undefined ? {} : { env }), ...(tokens ? { tokens } : {}), ...(trustPrograms ? { trustPrograms } : {}) };
}

export function buildSecretCommand(positionals: string[], flags: SecretFlags): SecretCommand {
  const [sub, secret, ...extra] = positionals;
  if (sub === "repair") {
    if (secret !== undefined) throw new UsageError("annex secret repair takes no name");
    const [option] = secretFlagsGiven(flags);
    if (option) throw new UsageError(`${option} does not apply to annex secret repair`);
    return { name: "secretRepair" };
  }
  if (sub !== "set" && sub !== "remove") throw new UsageError("Use annex secrets, annex secret set <name>, annex secret remove <name> or annex secret repair");
  if (extra.length) throw new UsageError(`annex secret ${sub} takes only a name. A value is never given on the command line: it would stay in the shell's history. You are asked for it, or it is read from a pipe`);
  if (!secret?.trim()) throw new UsageError(`annex secret ${sub} needs the secret's name`);
  const given = secretFlagsGiven(flags);
  if (sub === "remove") {
    if (given.length) throw new UsageError(`${given[0]} does not apply to annex secret remove`);
    return { name: "secretRemove", secret };
  }
  if (flags.hosts === undefined && flags.programs === undefined) throw new UsageError("Say where it may be used: --hosts, or --programs with --env");
  const [stops, keeps] = [flags["stop-running"], flags["keep-running"]];
  if (stops && keeps) throw new UsageError("Give --stop-running or --keep-running, not both");
  return { name: "secretSet", secret, settings: settingsFrom(flags), ...(stops ? { running: "stop" } : keeps ? { running: "keep" } : {}) };
}
