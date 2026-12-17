import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign, type JsonWebKey } from "node:crypto";

export interface PushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export class PushInputError extends Error {}

export const MAX_ENDPOINT_CHARS = 2048;
export const MAX_PUSH_PAYLOAD_BYTES = 2048;
const P256_PUBLIC_KEY_BYTES = 65;
const AUTH_SECRET_BYTES = 16;
const SALT_BYTES = 16;
const RECORD_SIZE = 4096;
const LAST_RECORD_DELIMITER = 2;
const HEADER_BYTES = SALT_BYTES + 4 + 1;
const CONTENT_KEY_BYTES = 16;
const NONCE_BYTES = 12;
const VAPID_LIFETIME_SECONDS = 12 * 60 * 60;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export function decodeKey(value: unknown, size: number): Buffer {
  if (typeof value !== "string" || !BASE64URL.test(value)) throw new PushInputError("invalid push key");
  const key = Buffer.from(value, "base64url");
  if (key.length !== size || key.toString("base64url") !== value) throw new PushInputError("invalid push key length");
  return key;
}

function requireCurvePoint(publicKey: Buffer): void {
  try {
    const probe = createECDH("prime256v1");
    probe.generateKeys();
    probe.computeSecret(publicKey);
  } catch {
    throw new PushInputError("push key is not a P-256 point");
  }
}

export function parseSubscription(value: unknown): PushSubscription {
  if (!value || typeof value !== "object") throw new PushInputError("subscription must be an object");
  const { endpoint, keys } = value as Partial<PushSubscription>;
  if (typeof endpoint !== "string" || endpoint.length > MAX_ENDPOINT_CHARS) throw new PushInputError(`endpoint must be text of up to ${MAX_ENDPOINT_CHARS} characters`);
  if (!keys || typeof keys !== "object") throw new PushInputError("subscription keys are missing");
  requireCurvePoint(decodeKey(keys.p256dh, P256_PUBLIC_KEY_BYTES));
  decodeKey(keys.auth, AUTH_SECRET_BYTES);
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

export function contentKeys(sharedSecret: Buffer, authSecret: Buffer, receiverPublic: Buffer, senderPublic: Buffer, salt: Buffer): { ikm: Buffer; key: Buffer; nonce: Buffer } {
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), receiverPublic, senderPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32));
  const key = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), CONTENT_KEY_BYTES));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), NONCE_BYTES));
  return { ikm, key, nonce };
}

export function encryptPush(payload: Buffer, subscription: PushSubscription, salt: Buffer = randomBytes(SALT_BYTES), senderPrivateKey?: Buffer): Buffer {
  if (payload.length > MAX_PUSH_PAYLOAD_BYTES) throw new PushInputError(`push payload exceeds ${MAX_PUSH_PAYLOAD_BYTES} bytes`);
  if (salt.length !== SALT_BYTES) throw new PushInputError("invalid push salt");
  const sender = createECDH("prime256v1");
  if (senderPrivateKey) sender.setPrivateKey(senderPrivateKey);
  else sender.generateKeys();
  const senderPublic = sender.getPublicKey();
  const receiverPublic = decodeKey(subscription.keys.p256dh, P256_PUBLIC_KEY_BYTES);
  const { key, nonce } = contentKeys(sender.computeSecret(receiverPublic), decodeKey(subscription.keys.auth, AUTH_SECRET_BYTES), receiverPublic, senderPublic, salt);
  const cipher = createCipheriv("aes-128-gcm", key, nonce);
  const record = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([LAST_RECORD_DELIMITER])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(HEADER_BYTES);
  salt.copy(header);
  header.writeUInt32BE(RECORD_SIZE, SALT_BYTES);
  header[HEADER_BYTES - 1] = senderPublic.length;
  return Buffer.concat([header, senderPublic, record]);
}

export function vapidAuthorization(endpoint: string, privateKey: JsonWebKey, publicKey: string, subject: string, now = Date.now()): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + VAPID_LIFETIME_SECONDS, sub: subject };
  const unsigned = `${encode({ typ: "JWT", alg: "ES256" })}.${encode(claims)}`;
  const key = createPrivateKey({ key: privateKey, format: "jwk" });
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `vapid t=${unsigned}.${signature}, k=${publicKey}`;
}
