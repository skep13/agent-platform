import type { Client } from "./client.js";
import { RequestError } from "./errors.js";
import { printableJson } from "./printable.js";
import { renderShares, shortId, shortRequest } from "./render.js";
import type { SharedItem } from "./types.js";

const WARNING = "Anyone with the link can read a fixed copy, without signing in, until it ends or you revoke it. Later changes do not reach the copy.";
const REQUEST_MARK = "Request in this task: ";
const DEFAULT_DAYS = 7;
const PREVIEW_ID = /^[A-Za-z0-9_-]{22}$/;
const TASK_ID_PREFIX = /^[0-9a-f-]+$/;

type Print = (text: string) => void;
type Ask = (question: string, signal?: AbortSignal) => Promise<string>;

const isPreviewId = (id: string) => PREVIEW_ID.test(id) && !TASK_ID_PREFIX.test(id);

async function sharedItem(client: Client, id: string): Promise<SharedItem> {
  return isPreviewId(id) ? { preview: id } : { task: await client.resolveId(id) };
}

const itemName = (item: SharedItem) => ("task" in item ? `task ${shortId(item.task)}` : `preview ${item.preview}`);

async function printRequest(client: Client, item: SharedItem, print: Print, json: boolean): Promise<void> {
  if (!("task" in item)) return;
  const request = shortRequest((await client.task(item.task)).prompt);
  print(json ? printableJson({ request }) : `${REQUEST_MARK}${request}`);
}

function shareQuestion(client: Client, item: SharedItem, days: number): string {
  return `Make a link to ${itemName(item)} on ${client.server} that lasts ${days} ${days === 1 ? "day" : "days"}? [y/N] `;
}

async function confirmed(client: Client, item: SharedItem, days: number, ask: Ask | undefined, signal: AbortSignal | undefined): Promise<boolean> {
  if (!ask) throw new RequestError("No link was made: run annex share in a terminal to confirm, or add --yes");
  const answer = (await ask(shareQuestion(client, item, days), signal).catch(() => "")).trim().toLowerCase();
  return answer === "y" || answer === "yes";
}

export async function shareCommand(client: Client, command: { id: string; days?: number; yes: boolean }, print: Print, json: boolean, io: { ask?: Ask; signal?: AbortSignal }): Promise<void> {
  const { reach } = await client.shares();
  const item = await sharedItem(client, command.id);
  if (json) print(printableJson({ warning: WARNING, reach }));
  else [WARNING, reach.note].forEach(print);
  const days = command.days ?? DEFAULT_DAYS;
  if (!command.yes && io.ask) await printRequest(client, item, print, json);
  if (!command.yes && !(await confirmed(client, item, days, io.ask, io.signal))) return print("No link was made.");
  const made = await client.makeShare(item, days);
  if (json) return print(JSON.stringify(made, null, 2));
  print(`Made link ${made.share.id} to ${itemName(item)}, ends ${made.share.expires.slice(0, 10)}. It is shown only now:`);
  print(made.url);
}

export async function sharesCommand(client: Client, print: Print, json: boolean): Promise<void> {
  const listed = await client.shares();
  print(json ? JSON.stringify(listed, null, 2) : renderShares(listed.shares, listed.reach));
}

export async function unshareCommand(client: Client, id: string, print: Print, json: boolean): Promise<void> {
  await client.revokeShare(id);
  print(json ? JSON.stringify({ revoked: id }) : `Revoked link ${id}. It no longer opens.`);
}
