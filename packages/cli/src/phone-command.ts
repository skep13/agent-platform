import type { Client } from "./client.js";
import { printable } from "./printable.js";

const QUIET_ZONE = 2;
const UNENCRYPTED = "This address is not encrypted: anyone on the same network can read and change what the phone sends. Use an https address where you can.";

export function drawQr(rows: string[]): string {
  const width = rows[0]!.length + QUIET_ZONE * 2;
  const blank = "0".repeat(width);
  const side = "0".repeat(QUIET_ZONE);
  const padded = [...Array<string>(QUIET_ZONE).fill(blank), ...rows.map((row) => side + row + side), ...Array<string>(QUIET_ZONE + 1).fill(blank)];
  const lines: string[] = [];
  for (let at = 0; at + 1 < padded.length; at += 2) {
    const lower = padded[at + 1]!;
    lines.push([...padded[at]!].map((upper, column) => ({ "00": "█", "01": "▀", "10": "▄", "11": " " })[`${upper}${lower[column]}`]).join(""));
  }
  return lines.join("\n");
}

export async function phoneCommand(client: Client, command: { phoneName?: string; address?: string }, print: (text: string) => void, json: boolean): Promise<void> {
  const made = await client.phoneCode({ ...(command.phoneName === undefined ? {} : { name: command.phoneName }), ...(command.address === undefined ? {} : { address: command.address }) });
  if (json) return print(JSON.stringify(made, null, 2));
  print(drawQr(made.qr));
  print(`Scan this in the phone app, or type:\n  address  ${printable(made.address)}\n  code     ${printable(made.code)}`);
  if (made.address.startsWith("http://")) print(UNENCRYPTED);
  print(`The code works once, until ${new Date(made.expires).toLocaleTimeString()}. The phone gets a token named "${printable(made.name)}"; end it with: annex token revoke ${printable(made.name)}`);
}
