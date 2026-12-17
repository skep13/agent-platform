import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { randomBytes } from "node:crypto";
import type { DataLevel } from "./data-policy.js";

export type UploadKind = "image" | "text";

export type ImageType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export const TEXT_TYPE = "text/plain";

export interface Upload {
  id: string;
  name: string;
  kind: UploadKind;
  type: ImageType | typeof TEXT_TYPE;
  size: number;
  data: DataLevel;
}

export interface UploadFile {
  name: string;
  bytes: Uint8Array;
}

export interface CheckedUpload extends Omit<Upload, "id" | "data"> {
  bytes: Uint8Array;
}

export const MAX_UPLOADS_PER_TASK = 5;
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_TASK_UPLOAD_BYTES = 12 * 1024 * 1024;
export const MAX_UPLOAD_NAME_CHARS = 120;

const BYTES_PER_MB = 1024 * 1024;

const IMAGE_EXTENSIONS: Record<string, ImageType> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const TEXT_EXTENSIONS = [".txt", ".md", ".log", ".json", ".csv"];

export const ALLOWED_EXTENSIONS = [...Object.keys(IMAGE_EXTENSIONS), ...TEXT_EXTENSIONS];

const PDF_EXTENSION = ".pdf";
const PDF_REFUSAL = "PDF files cannot be uploaded, since no PDF reader comes with the core. Save the text as a .txt file and upload that";
const NAME_UNSAFE = /[^\p{L}\p{N} ._()[\]-]/gu;
const LEADING_DOTS_AND_SPACES = /^[.\s]+/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const UPLOAD_ID = /^[0-9a-f]{16}$/;
const UPLOAD_ID_BYTES = 8;
const PRIVATE_FILE = 0o600;
const PRIVATE_DIR = 0o700;
const NUL = 0;

export class UploadError extends Error {
  constructor(
    message: string,
    readonly kind: "invalid" | "too_large",
  ) {
    super(message);
    this.name = "UploadError";
  }
}

const megabytes = (bytes: number) => `${bytes / BYTES_PER_MB} MB`;

const startsWith = (bytes: Uint8Array, expected: number[], at = 0) => expected.every((b, i) => bytes[at + i] === b);

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

const IMAGE_SIGNATURES: { type: ImageType; matches: (bytes: Uint8Array) => boolean }[] = [
  { type: "image/png", matches: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { type: "image/jpeg", matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  { type: "image/gif", matches: (b) => startsWith(b, ascii("GIF87a")) || startsWith(b, ascii("GIF89a")) },
  { type: "image/webp", matches: (b) => startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WEBP"), 8) },
];

export function sniffImage(bytes: Uint8Array): ImageType | null {
  return IMAGE_SIGNATURES.find((s) => s.matches(bytes))?.type ?? null;
}

export function isPlainText(bytes: Uint8Array): boolean {
  if (bytes.includes(NUL)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export function cleanUploadName(given: string): string {
  const base = given.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.normalize("NFC").replace(NAME_UNSAFE, "_").replace(LEADING_DOTS_AND_SPACES, "").trim();
  const name = cleaned.length > MAX_UPLOAD_NAME_CHARS ? cleaned.slice(-MAX_UPLOAD_NAME_CHARS).replace(LEADING_DOTS_AND_SPACES, "") : cleaned;
  if (!name || !extname(name)) throw new UploadError(`"${cleaned.slice(0, MAX_UPLOAD_NAME_CHARS)}" is not an allowed file name: give a name with an extension`, "invalid");
  return name;
}

export function checkUpload(file: UploadFile): CheckedUpload {
  const name = cleanUploadName(file.name);
  const extension = extname(name).toLowerCase();
  const size = file.bytes.byteLength;
  if (extension === PDF_EXTENSION) throw new UploadError(`${name}: ${PDF_REFUSAL}`, "invalid");
  if (!ALLOWED_EXTENSIONS.includes(extension)) throw new UploadError(`${name}: only these file types can be uploaded: ${ALLOWED_EXTENSIONS.join(", ")}`, "invalid");
  if (size === 0) throw new UploadError(`${name} is empty`, "invalid");
  if (size > MAX_UPLOAD_BYTES) throw new UploadError(`${name} is over ${megabytes(MAX_UPLOAD_BYTES)}`, "too_large");
  const image = sniffImage(file.bytes);
  if (extension in IMAGE_EXTENSIONS) {
    if (!image) throw new UploadError(`${name} is not a PNG, JPEG, WebP or GIF image`, "invalid");
    return { name, kind: "image", type: image, size, bytes: file.bytes };
  }
  if (image || !isPlainText(file.bytes)) throw new UploadError(`${name} is not plain UTF-8 text`, "invalid");
  return { name, kind: "text", type: TEXT_TYPE, size, bytes: file.bytes };
}

export function checkUploads(files: UploadFile[], already: Pick<Upload, "size">[] = []): CheckedUpload[] {
  if (already.length + files.length > MAX_UPLOADS_PER_TASK) throw new UploadError(`a task can have at most ${MAX_UPLOADS_PER_TASK} uploads`, "too_large");
  const checked = files.map(checkUpload);
  const total = [...already, ...checked].reduce((sum, u) => sum + u.size, 0);
  if (total > MAX_TASK_UPLOAD_BYTES) throw new UploadError(`a task's uploads can be at most ${megabytes(MAX_TASK_UPLOAD_BYTES)} in all`, "too_large");
  return checked;
}

export function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

function decodeBase64(name: string, text: string): Uint8Array {
  if (text.length > base64Length(MAX_UPLOAD_BYTES)) throw new UploadError(`${name} is over ${megabytes(MAX_UPLOAD_BYTES)}`, "too_large");
  if (text.length % 4 !== 0 || !BASE64.test(text)) throw new UploadError(`${name}: data must be base64`, "invalid");
  return new Uint8Array(Buffer.from(text, "base64"));
}

export function readUploadFiles(raw: unknown): UploadFile[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new UploadError('files must be a list of { "name", "data" } with data in base64', "invalid");
  if (raw.length > MAX_UPLOADS_PER_TASK) throw new UploadError(`a task can have at most ${MAX_UPLOADS_PER_TASK} uploads`, "too_large");
  return raw.map((entry: unknown) => {
    const file = entry as { name?: unknown; data?: unknown } | null;
    if (typeof file?.name !== "string" || typeof file.data !== "string") throw new UploadError('each file needs a "name" and base64 "data"', "invalid");
    return { name: file.name, bytes: decodeBase64(file.name.slice(0, MAX_UPLOAD_NAME_CHARS), file.data) };
  });
}

export const hasImages = (uploads: Pick<Upload, "kind">[]) => uploads.some((u) => u.kind === "image");

export const isUploadId = (value: string) => UPLOAD_ID.test(value);

const newUploadId = () => randomBytes(UPLOAD_ID_BYTES).toString("hex");

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class UploadStore {
  private memory = new Map<string, Uint8Array>();
  private dir: string | null;

  constructor(dataDir: string | null) {
    this.dir = dataDir ? join(dataDir, "uploads") : null;
  }

  private taskDir(taskId: string): string {
    return join(this.dir!, taskId);
  }

  save(taskId: string, checked: CheckedUpload[], data: DataLevel): Upload[] {
    const saved: Upload[] = [];
    try {
      if (this.dir && checked.length) mkdirSync(this.taskDir(taskId), { recursive: true, mode: PRIVATE_DIR });
      for (const { bytes, ...meta } of checked) {
        const upload: Upload = { id: newUploadId(), ...meta, data };
        if (this.dir) writeFileSync(join(this.taskDir(taskId), upload.id), bytes, { mode: PRIVATE_FILE, flag: "wx" });
        else this.memory.set(`${taskId}/${upload.id}`, bytes);
        saved.push(upload);
      }
    } catch (e) {
      this.forget(taskId, saved);
      throw new Error(`Could not save the uploads of task ${taskId}: ${reason(e)}`, { cause: e });
    }
    return saved;
  }

  private forget(taskId: string, uploads: Upload[]): void {
    for (const upload of uploads) {
      if (this.dir) rmSync(join(this.taskDir(taskId), upload.id), { force: true });
      else this.memory.delete(`${taskId}/${upload.id}`);
    }
  }

  read(taskId: string, upload: Upload): Uint8Array {
    if (!isUploadId(upload.id)) throw new Error(`The upload "${upload.name}" of task ${taskId} has a malformed id`);
    if (!this.dir) {
      const kept = this.memory.get(`${taskId}/${upload.id}`);
      if (!kept) throw new Error(`The upload "${upload.name}" of task ${taskId} is missing`);
      return kept;
    }
    try {
      return readFileSync(join(this.taskDir(taskId), upload.id));
    } catch (e) {
      throw new Error(`The upload "${upload.name}" of task ${taskId} could not be read from ${this.dir}: ${reason(e)}`, { cause: e });
    }
  }
}
