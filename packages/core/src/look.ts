import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "./config.js";
import { isRecord, readKept, writeKept } from "./kept-file.js";
import { logoArt } from "./look-art.js";
import { BYTES_PER_MB, imageSize, sniffImage, type ImageType } from "./uploads.js";

/**
 * What the owner made of their agent: its name, its picture (beside its messages) and its logo (the app's mark
 * and icon). Kept in ~/.annex beside the owner's profile. What is not chosen stays as it comes: the name from
 * brand.name in config.yaml, and the Oriole.
 */

export const LOOK_IMAGES = ["picture", "logo"] as const;
export type LookImage = (typeof LOOK_IMAGES)[number];
export const isLookImage = (v: unknown): v is LookImage => LOOK_IMAGES.includes(v as LookImage);

export const MAX_AGENT_NAME = 32;
export const MAX_LOOK_BYTES = 2 * BYTES_PER_MB;
export const MAX_LOOK_SIDE = 2048;

const PRODUCT = DEFAULT_CONFIG.brand.name;
const ENDINGS: Record<ImageType, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

interface SavedImage {
  /** The start of the file's hash. It names the file, and a new picture gets a new address. */
  id: string;
  type: ImageType;
  width: number;
  height: number;
}
type Saved = { name?: string } & Partial<Record<LookImage, SavedImage>>;

export interface LookView {
  name: string;
  /** What the name goes back to. */
  defaultName: string;
  /** Where each image is, or null while it is the one Oriel comes with. */
  picture: string | null;
  logo: string | null;
}

export class LookError extends Error {
  constructor(
    message: string,
    readonly kind: "invalid" | "too_large" = "invalid",
  ) {
    super(message);
    this.name = "LookError";
  }
}

// Control characters, line breaks and marks that turn text around have no place in a name that is printed in
// a terminal and given to the model. The joiner (U+200D) stays: emoji are built with it.
const HIDDEN = /[\p{Cc}\p{Cs}\p{Co}\p{Zl}\p{Zp}]|(?!\u200d)\p{Cf}/u;
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

export function cleanAgentName(given: unknown): string {
  if (typeof given !== "string") throw new LookError("The name must be text.");
  const name = given.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!name) return "";
  if (HIDDEN.test(name) || !VISIBLE.test(name)) throw new LookError("That name has characters that can't be shown. Use letters, numbers, spaces or emoji.");
  if ([...name].length > MAX_AGENT_NAME) throw new LookError(`The name is limited to ${MAX_AGENT_NAME} characters.`);
  return name;
}

/** Goes by what is in the file, not by its name. An SVG is refused: it is a page that can carry scripts, not a picture. */
export function checkLookImage(bytes: Uint8Array): Omit<SavedImage, "id"> {
  if (bytes.byteLength === 0) throw new LookError("That file is empty.");
  if (bytes.byteLength > MAX_LOOK_BYTES) throw new LookError(`That image is over ${MAX_LOOK_BYTES / BYTES_PER_MB} MB.`, "too_large");
  const type = sniffImage(bytes);
  if (!type) throw new LookError("That isn't a PNG, JPEG, WebP or GIF image.");
  const size = imageSize(bytes, type);
  if (!size) throw new LookError("That image is damaged: its width and height can't be read.");
  if (size.width > MAX_LOOK_SIDE || size.height > MAX_LOOK_SIDE) throw new LookError(`That image is ${size.width} x ${size.height} pixels. It can be at most ${MAX_LOOK_SIDE} on each side.`, "too_large");
  return { type, ...size };
}

const IMAGE_ID = /^[0-9a-f]{16}$/;
const soundImage = (v: unknown): boolean => {
  if (v === undefined) return true;
  const { id, type, width, height } = (isRecord(v) ? v : {}) as Partial<SavedImage>;
  return typeof id === "string" && IMAGE_ID.test(id) && typeof type === "string" && Object.hasOwn(ENDINGS, type) && Number.isInteger(width) && Number.isInteger(height);
};
const sound = (v: unknown): boolean => {
  if (!isRecord(v)) return false;
  const saved = v as Saved;
  return ["string", "undefined"].includes(typeof saved.name) && LOOK_IMAGES.every((which) => soundImage(saved[which]));
};

export class Look {
  private saved: Saved;
  private readonly file: string;
  private readonly folder: string;

  constructor(
    home: string,
    readonly defaultName: string = PRODUCT,
  ) {
    this.file = join(home, "look.json");
    this.folder = join(home, "look");
    this.saved = readKept<Saved>(this.file, {}, sound);
  }

  get name(): string {
    return this.saved.name || this.defaultName;
  }

  view(): LookView {
    const at = (which: LookImage, path: string) => (this.saved[which] ? `${path}?v=${this.saved[which].id}` : null);
    return { name: this.name, defaultName: this.defaultName, picture: at("picture", "/api/look/picture"), logo: at("logo", LOGO_PATH) };
  }

  setName(given: unknown): void {
    const name = cleanAgentName(given);
    const { name: _old, ...rest } = this.saved;
    this.save(name && name !== this.defaultName ? { ...rest, name } : rest);
  }

  setImage(which: LookImage, bytes: Uint8Array): void {
    const checked = checkLookImage(bytes);
    const id = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const image = { id, ...checked };
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    writeKept(this.pathOf(which, image), bytes);
    this.save({ ...this.saved, [which]: image });
  }

  /** Back to how it comes: one image, or everything. */
  reset(which?: LookImage): void {
    const { [which ?? "logo"]: _old, ...rest } = this.saved;
    this.save(which ? rest : {});
  }

  image(which: LookImage): { bytes: Uint8Array<ArrayBuffer>; type: ImageType; id: string; width: number; height: number } | null {
    const image = this.saved[which];
    if (!image) return null;
    try {
      return { ...image, bytes: new Uint8Array(readFileSync(this.pathOf(which, image))) };
    } catch {
      return null; // gone from the disk: the one it comes with is shown
    }
  }

  /** The logo for a terminal, in half blocks. Undefined for the Oriole, null when this logo can't be drawn there. */
  art(): string[] | null | undefined {
    if (!this.saved.logo) return undefined;
    const logo = this.image("logo");
    return logo ? logoArt(logo.bytes) : undefined;
  }

  private pathOf(which: LookImage, { id, type }: SavedImage): string {
    return join(this.folder, `${which}-${id}.${ENDINGS[type]}`);
  }

  private save(next: Saved): void {
    writeKept(this.file, `${JSON.stringify(next, null, 2)}\n`);
    this.saved = next;
    this.dropUnused();
  }

  /** Someone who takes a photo away expects it to be gone. */
  private dropUnused(): void {
    const used = LOOK_IMAGES.flatMap((which) => (this.saved[which] ? [this.pathOf(which, this.saved[which])] : []));
    try {
      for (const name of readdirSync(this.folder)) if (!used.includes(join(this.folder, name))) rmSync(join(this.folder, name), { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error(`An old picture could not be removed from ${this.folder}: ${(e as Error).message}`);
    }
  }
}

/** Outside /api, like the manifest: the browser fetches an app's icon without signing in. */
export const LOGO_PATH = "/look/logo";

/** For an agent with a name of its own. The guide, the commands and the settings still say Oriel, so it has to know both. */
export const nameNote = (name: string): string =>
  name === PRODUCT ? "" : ` ${JSON.stringify(name)} is the name your owner gave you: use it for yourself. The app you run in is called ${PRODUCT}, and its guide and commands say ${PRODUCT} where they mean you.`;

const escaped = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The app's page with the chosen name and logo in its head, so they are there before anything has loaded, also when signed out. */
export function pageWithLook(html: string, { name, logo }: LookView): string {
  const said = escaped(name);
  let page = name === PRODUCT ? html : html.replace(/<title>[^<]*<\/title>/, () => `<title>${said}</title>\n    <meta name="application-name" content="${said}" />`);
  if (logo) page = page.replace(/(<link rel="(?:icon|apple-touch-icon)" href=")[^"]*(")/g, (_, before: string, after: string) => `${before}${escaped(logo)}${after}`);
  return page;
}
