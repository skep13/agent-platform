import type { SendingRequest } from "./job-browser-gate.js";
import type { FormField, FormSend } from "./job-browser-page.js";

const FORM_TYPE = "application/x-www-form-urlencoded";

const withoutQuery = (address: string): string => {
  const url = new URL(address);
  return `${url.origin}${url.pathname}`;
};

const withoutHash = (address: string): string => address.replace(/#.*$/s, "");

const oneLineEnd = (text: string): string => text.replace(/\r\n?/g, "\n");

function hasFields(sent: URLSearchParams, shown: FormField[]): boolean {
  const pairs = [...sent];
  return pairs.length === shown.length && shown.every(({ name, value }, i) => oneLineEnd(name) === oneLineEnd(pairs[i]![0]) && (value === null || oneLineEnd(value) === oneLineEnd(pairs[i]![1])));
}

export function opensAsShown(shown: FormSend, method: string, address: string): boolean {
  if (method !== shown.method) return false;
  if (method === "POST") return withoutHash(address) === withoutHash(shown.address);
  return withoutQuery(address) === withoutQuery(shown.address) && hasFields(new URL(address).searchParams, shown.fields);
}

export function sendsAsShown(shown: FormSend, { method, address, type, body }: SendingRequest): boolean {
  return method === "POST" && opensAsShown(shown, method, address) && type.toLowerCase().startsWith(FORM_TYPE) && hasFields(new URLSearchParams(body), shown.fields);
}

export function typedInto(sends: FormSend, field: string | undefined, text: string): FormSend {
  return { ...sends, fields: sends.fields.map((one) => (one.name === field && one.value !== null ? { ...one, value: text } : one)) };
}
