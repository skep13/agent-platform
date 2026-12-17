import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  token?: string;
}

export interface UploadFile {
  name: string;
  bytes: Uint8Array;
}

export interface CheckedUpload extends Omit<Upload, "id" | "data" | "token"> {
  bytes: Uint8Array;
}

export interface UploadLimits {
  maxStoredMB: number;
  perTokenMB: number;
}

export const DEFAULT_UPLOAD_LIMITS: UploadLimits = { maxStoredMB: 1024, perTokenMB: 256 };

export const MAX_UPLOADS_PER_TASK = 5;
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_TASK_UPLOAD_BYTES = 12 * 1024 * 1024;
export const MAX_UPLOAD_NAME_CHARS = 120;
export const MAX_IMAGE_PIXELS = 40_000_000;

export const BYTES_PER_MB = 1024 * 1024;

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
const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UPLOAD_ID_BYTES = 8;
const PRIVATE_FILE = 0o600;
const PRIVATE_DIR = 0o700;
const NUL = 0;

export class UploadError extends Error {
  constructor(
    message: string,
    readonly kind: "invalid" | "too_large" | "no_room",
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

export interface ImageSize {
  width: number;
  height: number;
}

const MAX_FRAMES = 4096;
const PNG_HEADER_END = 24;
const PNG_FIRST_CHUNK_AFTER_HEADER = 33;
const PNG_CHUNK_HEAD = 8;
const PNG_CHUNK_CRC = 4;
const PNG_FRAME_FIELDS_END = 20;
const GIF_HEADER_END = 13;
const GIF_IMAGE = 0x2c;
const GIF_EXTENSION = 0x21;
const GIF_TRAILER = 0x3b;
const GIF_DESCRIPTOR_SIZE = 10;
const GIF_HAS_COLOR_TABLE = 0x80;
const GIF_COLOR_TABLE_BITS = 0x07;
const WEBP_FIRST_CHUNK = 12;
const WEBP_CHUNK_HEAD = 8;
const VP8_HEADER_SIZE = 18;
const VP8L_HEADER_SIZE = 13;
const VP8X_HEADER_SIZE = 18;
const ANMF_HEADER_SIZE = 20;
const JPEG_FIRST_MARKER = 2;
const JPEG_MARKER = 0xff;
const JPEG_START_OF_SCAN = 0xda;
const JPEG_END_OF_IMAGE = 0xd9;
const JPEG_SOF_SIZE_END = 9;
const JPEG_NOT_SOF = [0xc4, 0xc8, 0xcc];
const VP8_START_CODE = [0x9d, 0x01, 0x2a];
const VP8L_SIGNATURE = 0x2f;
const FOURTEEN_BITS = 0x3fff;

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const uint24 = (view: DataView, at: number) => view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16);

const largest = (a: ImageSize, b: ImageSize): ImageSize => ({ width: Math.max(a.width, b.width), height: Math.max(a.height, b.height) });

const isStandaloneJpegMarker = (marker: number) => marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9);

const isJpegFrameStart = (marker: number) => marker >= 0xc0 && marker <= 0xcf && !JPEG_NOT_SOF.includes(marker);

function pngSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length < PNG_HEADER_END || !startsWith(bytes, ascii("IHDR"), 12)) return null;
  const view = viewOf(bytes);
  let size: ImageSize = { width: view.getUint32(16), height: view.getUint32(20) };
  let frames = 0;
  for (let at = PNG_FIRST_CHUNK_AFTER_HEADER; at + PNG_CHUNK_HEAD <= bytes.length; at += PNG_CHUNK_HEAD + view.getUint32(at) + PNG_CHUNK_CRC) {
    if (startsWith(bytes, ascii("IEND"), at + 4)) break;
    if (!startsWith(bytes, ascii("fcTL"), at + 4)) continue;
    const data = at + PNG_CHUNK_HEAD;
    if (++frames > MAX_FRAMES || data + PNG_FRAME_FIELDS_END > bytes.length) return null;
    size = largest(size, { width: view.getUint32(data + 12) + view.getUint32(data + 4), height: view.getUint32(data + 16) + view.getUint32(data + 8) });
  }
  return size;
}

const gifColorTableBytes = (packed: number) => (packed & GIF_HAS_COLOR_TABLE ? 3 * 2 ** ((packed & GIF_COLOR_TABLE_BITS) + 1) : 0);

function skipGifSubBlocks(bytes: Uint8Array, at: number): number {
  while (at < bytes.length && bytes[at] !== 0) at += bytes[at]! + 1;
  return at + 1;
}

function gifSize(bytes: Uint8Array): ImageSize | null {
  if (bytes.length < GIF_HEADER_END) return null;
  const view = viewOf(bytes);
  let size: ImageSize = { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  let frames = 0;
  let at = GIF_HEADER_END + gifColorTableBytes(bytes[10]!);
  while (at < bytes.length && bytes[at] !== GIF_TRAILER) {
    if (bytes[at] === GIF_EXTENSION) {
      at = skipGifSubBlocks(bytes, at + 2);
      continue;
    }
    if (bytes[at] !== GIF_IMAGE || ++frames > MAX_FRAMES || at + GIF_DESCRIPTOR_SIZE > bytes.length) return null;
    size = largest(size, { width: view.getUint16(at + 1, true) + view.getUint16(at + 5, true), height: view.getUint16(at + 3, true) + view.getUint16(at + 7, true) });
    at = skipGifSubBlocks(bytes, at + GIF_DESCRIPTOR_SIZE + gifColorTableBytes(bytes[at + 9]!) + 1);
  }
  return size;
}

function vp8Size(bytes: Uint8Array, view: DataView, at: number): ImageSize | null {
  if (at + VP8_HEADER_SIZE > bytes.length || !startsWith(bytes, VP8_START_CODE, at + 11)) return null;
  return { width: view.getUint16(at + 14, true) & FOURTEEN_BITS, height: view.getUint16(at + 16, true) & FOURTEEN_BITS };
}

function vp8lSize(bytes: Uint8Array, view: DataView, at: number): ImageSize | null {
  if (at + VP8L_HEADER_SIZE > bytes.length || bytes[at + 8] !== VP8L_SIGNATURE) return null;
  const bits = view.getUint32(at + 9, true);
  return { width: (bits & FOURTEEN_BITS) + 1, height: ((bits >>> 14) & FOURTEEN_BITS) + 1 };
}

function anmfSize(bytes: Uint8Array, view: DataView, at: number): ImageSize | null {
  if (at + ANMF_HEADER_SIZE > bytes.length) return null;
  const body = at + WEBP_CHUNK_HEAD;
  return { width: uint24(view, body) * 2 + uint24(view, body + 6) + 1, height: uint24(view, body + 3) * 2 + uint24(view, body + 9) + 1 };
}

const WEBP_FRAME_READERS: Record<string, (bytes: Uint8Array, view: DataView, at: number) => ImageSize | null> = {
  "VP8 ": vp8Size,
  VP8L: vp8lSize,
  ANMF: anmfSize,
};

const webpChunkName = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

function webpExtendedSize(bytes: Uint8Array, view: DataView): ImageSize | null {
  if (WEBP_FIRST_CHUNK + VP8X_HEADER_SIZE > bytes.length) return null;
  let size: ImageSize = { width: uint24(view, 24) + 1, height: uint24(view, 27) + 1 };
  let frames = 0;
  const next = (at: number) => at + WEBP_CHUNK_HEAD + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) % 2);
  for (let at = next(WEBP_FIRST_CHUNK); at + WEBP_CHUNK_HEAD <= bytes.length; at = next(at)) {
    const reader = WEBP_FRAME_READERS[webpChunkName(bytes, at)];
    if (!reader) continue;
    const frame = ++frames > MAX_FRAMES ? null : reader(bytes, view, at);
    if (!frame) return null;
    size = largest(size, frame);
  }
  return size;
}

function webpSize(bytes: Uint8Array): ImageSize | null {
  const view = viewOf(bytes);
  if (startsWith(bytes, ascii("VP8 "), WEBP_FIRST_CHUNK)) return vp8Size(bytes, view, WEBP_FIRST_CHUNK);
  if (startsWith(bytes, ascii("VP8L"), WEBP_FIRST_CHUNK)) return vp8lSize(bytes, view, WEBP_FIRST_CHUNK);
  if (startsWith(bytes, ascii("VP8X"), WEBP_FIRST_CHUNK)) return webpExtendedSize(bytes, view);
  return null;
}

function jpegSize(bytes: Uint8Array): ImageSize | null {
  const view = viewOf(bytes);
  let found: ImageSize | null = null;
  let at = JPEG_FIRST_MARKER;
  while (at + 1 < bytes.length) {
    if (bytes[at] !== JPEG_MARKER) return null;
    const marker = bytes[at + 1]!;
    if (marker === JPEG_START_OF_SCAN || marker === JPEG_END_OF_IMAGE) break;
    if (marker === JPEG_MARKER) {
      at += 1;
      continue;
    }
    if (isStandaloneJpegMarker(marker)) {
      at += 2;
      continue;
    }
    if (at + JPEG_SOF_SIZE_END > bytes.length) break;
    if (isJpegFrameStart(marker)) {
      if (found) return null;
      found = { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    }
    at += 2 + view.getUint16(at + 2);
  }
  return found;
}

const IMAGE_SIZE_READERS: Record<ImageType, (bytes: Uint8Array) => ImageSize | null> = {
  "image/png": pngSize,
  "image/gif": gifSize,
  "image/webp": webpSize,
  "image/jpeg": jpegSize,
};

export function imageSize(bytes: Uint8Array, type: ImageType): ImageSize | null {
  const size = IMAGE_SIZE_READERS[type](bytes);
  return size && size.width > 0 && size.height > 0 ? size : null;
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

const LONE_SURROGATE = /\p{Cs}/gu;
const REPLACEMENT_CHARACTER = "\ufffd";

export const wellFormed = (text: string) => text.replace(LONE_SURROGATE, REPLACEMENT_CHARACTER);

export function cleanUploadName(given: string): string {
  const base = given.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = Array.from(base.normalize("NFC").replace(NAME_UNSAFE, "_").replace(LEADING_DOTS_AND_SPACES, "").trim());
  const name = cleaned.length > MAX_UPLOAD_NAME_CHARS ? cleaned.slice(-MAX_UPLOAD_NAME_CHARS).join("").replace(LEADING_DOTS_AND_SPACES, "") : cleaned.join("");
  if (!name || !extname(name)) throw new UploadError(`"${cleaned.slice(0, MAX_UPLOAD_NAME_CHARS).join("")}" is not an allowed file name: give a name with an extension`, "invalid");
  return name;
}

function checkImageSize(name: string, bytes: Uint8Array, type: ImageType): void {
  const dimensions = imageSize(bytes, type);
  if (!dimensions) throw new UploadError(`${name}: its width and height could not be read`, "invalid");
  if (dimensions.width * dimensions.height > MAX_IMAGE_PIXELS) {
    throw new UploadError(`${name} is ${dimensions.width} x ${dimensions.height} pixels; images can be at most ${MAX_IMAGE_PIXELS / 1_000_000} megapixels`, "too_large");
  }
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
    checkImageSize(name, file.bytes, image);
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

const DISK_BLOCK_BYTES = 4096;

export const FOLDER_DISK_BYTES = DISK_BLOCK_BYTES;

const diskBytes = (size: number) => Math.ceil(size / DISK_BLOCK_BYTES) * DISK_BLOCK_BYTES;

export const uploadDiskBytes = (uploads: Pick<Upload, "size">[]) => uploads.reduce((sum, u) => sum + diskBytes(u.size), 0);

const newUploadId = () => randomBytes(UPLOAD_ID_BYTES).toString("hex");

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

function requireTaskId(taskId: string): void {
  if (!TASK_ID.test(taskId)) throw new Error(`"${taskId}" is not a task id, so it has no uploads folder`);
}

function folderDiskBytes(dir: string, skipped: string[]): number {
  return readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sum + FOLDER_DISK_BYTES + folderDiskBytes(path, skipped);
    if (entry.isFile()) return sum + diskBytes(lstatSync(path).size);
    skipped.push(path);
    return sum;
  }, 0);
}

const isEexist = (e: unknown) => (e as NodeJS.ErrnoException).code === "EEXIST";

export class UploadStore {
  private memory = new Map<string, Uint8Array>();
  private dir: string | null;
  private stored = 0;

  constructor(
    dataDir: string | null,
    private maxStoredBytes = DEFAULT_UPLOAD_LIMITS.maxStoredMB * BYTES_PER_MB,
  ) {
    this.dir = dataDir ? join(dataDir, "uploads") : null;
    if (this.dir && existsSync(this.dir)) {
      chmodSync(this.dir, PRIVATE_DIR);
      const skipped: string[] = [];
      this.stored = folderDiskBytes(this.dir, skipped);
      if (skipped.length) console.warn(`Uploads not counted, since each is not a regular file or folder: ${skipped.join(", ")}`);
    }
  }

  get storedBytes(): number {
    return this.stored;
  }

  private taskDir(taskId: string): string {
    requireTaskId(taskId);
    return join(this.dir!, taskId);
  }

  private hasFolder(taskId: string): boolean {
    if (this.dir) return existsSync(this.taskDir(taskId));
    return [...this.memory.keys()].some((key) => key.startsWith(`${taskId}/`));
  }

  private checkRoom(adding: number): void {
    if (this.stored + adding <= this.maxStoredBytes) return;
    throw new UploadError(`uploads are full: ${megabytes(this.maxStoredBytes)} may be kept in all (tasks.uploads.maxStoredMB in config.yaml), and ${(this.stored / BYTES_PER_MB).toFixed(1)} MB is kept now. Reject tasks you are done with to free room`, "no_room");
  }

  save(taskId: string, checked: CheckedUpload[], data: DataLevel, token?: string): Upload[] {
    if (!checked.length) return [];
    requireTaskId(taskId);
    const newFolder = !this.hasFolder(taskId);
    const adding = uploadDiskBytes(checked) + (newFolder ? FOLDER_DISK_BYTES : 0);
    this.checkRoom(adding);
    const saved: Upload[] = [];
    let writing: string | null = null;
    try {
      if (this.dir) {
        mkdirSync(this.dir, { recursive: true, mode: PRIVATE_DIR });
        mkdirSync(this.taskDir(taskId), { recursive: true, mode: PRIVATE_DIR });
      }
      for (const { bytes, ...meta } of checked) {
        const upload: Upload = { id: newUploadId(), ...meta, data, ...(token ? { token } : {}) };
        if (this.dir) {
          writing = join(this.taskDir(taskId), upload.id);
          writeFileSync(writing, bytes, { mode: PRIVATE_FILE, flag: "wx" });
          writing = null;
        } else this.memory.set(`${taskId}/${upload.id}`, bytes);
        saved.push(upload);
      }
    } catch (e) {
      const partial = writing && !isEexist(e) ? [writing] : [];
      const undone = this.undoSave(taskId, saved, partial, newFolder);
      throw new Error(`Could not save the uploads of task ${taskId}: ${reason(e)}${undone}`, { cause: e });
    }
    this.stored += adding;
    return saved;
  }

  private undoSave(taskId: string, saved: Upload[], partial: string[], newFolder: boolean): string {
    try {
      if (!this.dir) {
        for (const upload of saved) this.memory.delete(`${taskId}/${upload.id}`);
      } else if (newFolder) {
        rmSync(this.taskDir(taskId), { recursive: true, force: true });
      } else {
        for (const path of [...saved.map((u) => join(this.taskDir(taskId), u.id)), ...partial]) rmSync(path, { force: true });
      }
      return "";
    } catch (e) {
      return `; the files written before it failed could not be removed either: ${reason(e)}`;
    }
  }

  removeTask(taskId: string): void {
    if (!this.dir) {
      if (this.hasFolder(taskId)) this.stored -= FOLDER_DISK_BYTES;
      for (const [key, bytes] of this.memory) {
        if (!key.startsWith(`${taskId}/`)) continue;
        this.memory.delete(key);
        this.stored -= diskBytes(bytes.byteLength);
      }
      return;
    }
    const dir = this.taskDir(taskId);
    if (!existsSync(dir)) return;
    try {
      const freed = lstatSync(dir).isDirectory() ? FOLDER_DISK_BYTES + folderDiskBytes(dir, []) : 0;
      rmSync(dir, { recursive: true, force: true });
      this.stored -= freed;
    } catch (e) {
      throw new Error(`Could not delete the uploads of task ${taskId} in ${this.dir}: ${reason(e)}`, { cause: e });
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
