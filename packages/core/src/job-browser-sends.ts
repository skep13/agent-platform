import { createHmac, randomBytes } from "node:crypto";
import type { SendingRequest } from "./job-browser-gate.js";
import type { FormField, FormSend, RawControl } from "./job-browser-page.js";
import { isPasswordName } from "./job-browser-words.js";

const FORM_TYPE = "application/x-www-form-urlencoded";
const DIGEST_KEY = randomBytes(32);

const withoutQuery = (address: string): string => {
  const url = new URL(address);
  return `${url.origin}${url.pathname}`;
};

const withoutHash = (address: string): string => address.replace(/#.*$/s, "");

export const oneLineEnd = (text: string): string => text.replace(/\r\n?/g, "\n");

export const digestOf = (data: string | Buffer): string => createHmac("sha256", DIGEST_KEY).update(data).digest("hex");

export const passwordDigest = (password: string): string => digestOf(oneLineEnd(password));

export function withoutSecrets({ sends, ...control }: RawControl): Omit<RawControl, "sends"> & { sends?: FormSend } {
  if (!sends) return control;
  return { ...control, sends: { ...sends, fields: sends.fields.map(({ name, value, isSecret, isChosen }) => (isSecret || (!isChosen && isPasswordName(name)) ? { name, value: null, digest: passwordDigest(value) } : { name, value })) } };
}

const isAsShown = (sent: string, { value, digest }: FormField): boolean => (value === null ? passwordDigest(sent) === digest : oneLineEnd(sent) === oneLineEnd(value));

function hasExactly(encoded: string, shown: FormField[]): boolean {
  const sent = new URLSearchParams(encoded);
  const pairs = [...sent];
  return sent.toString() === encoded && pairs.length === shown.length && shown.every((field, i) => oneLineEnd(field.name) === oneLineEnd(pairs[i]![0]) && isAsShown(pairs[i]![1], field));
}

export function opensAsShown(shown: FormSend, method: string, address: string): boolean {
  if (method !== shown.method) return false;
  if (method === "POST") return withoutHash(address) === withoutHash(shown.address);
  return withoutQuery(address) === withoutQuery(shown.address) && hasExactly(new URL(address).search.slice(1), shown.fields);
}

export function sendsAsShown(shown: FormSend, { method, address, type, headers, hasCookies, body }: SendingRequest): boolean {
  if (hasCookies && !shown.hasCookies) return false;
  return opensAsShown(shown, method, address) && type.toLowerCase() === FORM_TYPE && !headers.length && hasExactly(body, shown.fields);
}

export function typedInto(sends: FormSend, field: string | undefined, text: string): FormSend {
  return { ...sends, fields: sends.fields.map((one) => (one.name !== field ? one : one.value === null ? { ...one, digest: passwordDigest(text) } : { ...one, value: text })) };
}
