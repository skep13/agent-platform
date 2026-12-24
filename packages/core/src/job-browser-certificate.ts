import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const MS_PER_DAY = 86_400_000;
const DAYS_VALID = 30;
const SERIAL_BYTES = 8;
const PEM_LINE = /.{1,64}/g;

const TAG = { integer: 0x02, bits: 0x03, text: 0x0c, time: 0x18, sequence: 0x30, set: 0x31, version: 0xa0 };
const ECDSA_WITH_SHA256 = Buffer.from("06082a8648ce3d040302", "hex");
const COMMON_NAME = Buffer.from("0603550403", "hex");
const VERSION_3 = Buffer.from([TAG.integer, 1, 2]);
const NO_UNUSED_BITS = Buffer.from([0]);

export interface Certificate {
  key: string;
  cert: string;
  pin: string;
}

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const length = body.length < 0x80 ? [body.length] : body.length < 0x100 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

const timeOf = (ms: number): Buffer => der(TAG.time, Buffer.from(new Date(ms).toISOString().replace(/[-:T]|\.\d+/g, "")));

const nameOf = (name: string): Buffer => der(TAG.sequence, der(TAG.set, der(TAG.sequence, COMMON_NAME, der(TAG.text, Buffer.from(name)))));

function newSerial(): Buffer {
  const serial = randomBytes(SERIAL_BYTES);
  serial[0] = 1;
  return der(TAG.integer, serial);
}

export function newCertificate(name: string): Certificate {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const publicPart = publicKey.export({ type: "spki", format: "der" });
  const algorithm = der(TAG.sequence, ECDSA_WITH_SHA256);
  const validity = der(TAG.sequence, timeOf(Date.now() - MS_PER_DAY), timeOf(Date.now() + DAYS_VALID * MS_PER_DAY));
  const body = der(TAG.sequence, der(TAG.version, VERSION_3), newSerial(), algorithm, nameOf(name), validity, nameOf(name), publicPart);
  const whole = der(TAG.sequence, body, algorithm, der(TAG.bits, NO_UNUSED_BITS, sign("sha256", body, privateKey)));
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${whole.toString("base64").match(PEM_LINE)!.join("\n")}\n-----END CERTIFICATE-----\n`,
    pin: createHash("sha256").update(publicPart).digest("base64"),
  };
}
