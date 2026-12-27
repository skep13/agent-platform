import type { Client } from "./client.js";
import { RequestError } from "./errors.js";
import type { NetworkCommand } from "./network-args.js";
import { printable } from "./printable.js";
import { refuseInClear } from "./secret-command.js";
import type { NetworkFix, NetworkStatus } from "./types.js";

type Print = (text: string) => void;

const UNLINKED = "Not linked to Annex. In Annex, open My models and choose Get a key for Oriel, then run: annex network link";

function describe(status: NetworkStatus, fixes: NetworkFix[]): string {
  if (!status.linked) return UNLINKED;
  if (!status.reachable) return printable(`Linked, but Annex can't be reached: ${status.error ?? "no answer"}`);
  const waiting = fixes.flatMap((fix) => [`  ${fix.id}  ${fix.title} (${fix.status === "taken" ? `started; tell Annex how it went: annex network worked ${fix.id}, or failed ${fix.id}` : `start it: annex network run ${fix.id}`})`, ...fix.files.map((file) => `       ${file.path}`)]);
  return printable([`Linked as ${status.owner ?? "?"} on ${status.hub}.`, ...(status.emailOk ? [] : ["Confirm your email in Annex to use the shared sandbox."]), ...(waiting.length ? ["Fixes for this computer:", ...waiting] : ["No fixes are waiting for this computer."])].join("\n"));
}

export async function networkCommand(client: Client, command: NetworkCommand, print: Print, json: boolean, readSecret?: (question: string) => Promise<string>): Promise<void> {
  const show = (result: unknown, text: string): void => print(json ? JSON.stringify(result, null, 2) : text);
  switch (command.action) {
    case "status": {
      const status = await client.network();
      const fixes = status.linked && status.reachable ? await client.networkFixes() : [];
      return show({ ...status, fixes }, describe(status, fixes));
    }
    case "link": {
      refuseInClear(client.server);
      const key = (await readSecret?.("Key from Annex (not shown): ").catch(() => ""))?.trim();
      if (!key) throw new RequestError("No key was given, so nothing was linked.");
      const status = await client.networkLink(key);
      return show(status, describe(status, []));
    }
    case "unlink":
      return show(await client.networkUnlink(), "Unlinked from Annex.");
    case "run": {
      const started = await client.networkFix<{ task: string }>(command.fix!, "run");
      return show(started, `Started as task ${printable(started.task)}. It asks before every step: annex watch ${printable(started.task)}`);
    }
    case "decline":
      return show(await client.networkFix(command.fix!, "decline"), "Declined.");
    default: {
      const isWorking = command.action === "worked";
      return show(await client.networkFix(command.fix!, "report", { ok: isWorking, note: isWorking ? "it worked" : "it didn't work" }), "Told Annex.");
    }
  }
}
