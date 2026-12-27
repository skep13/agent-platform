import { useSyncExternalStore } from "react";

/** The name used until the core has said another: the same default as brand.name there. */
export const DEFAULT_NAME = "Oriel";
const DEFAULT_LOGO = "/mark.svg";
const DEFAULT_ICON = "/icon.svg";
const DEFAULT_TOUCH_ICON = "/icon-192.png";

/** What the owner calls their agent, and where its picture and logo are (null: the ones Oriel comes with). */
export interface Look {
  name: string;
  picture: string | null;
  logo: string | null;
}

const link = (rel: string) => document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);

/** The core writes the name and logo into the page, so they are right before anything has loaded, also when signed out. */
function fromPage(): Look {
  if (typeof document === "undefined") return { name: DEFAULT_NAME, picture: null, logo: null };
  const icon = link("icon")?.getAttribute("href") ?? DEFAULT_ICON;
  return {
    name: document.querySelector<HTMLMetaElement>('meta[name="application-name"]')?.content || DEFAULT_NAME,
    picture: null,
    logo: icon === DEFAULT_ICON ? null : icon,
  };
}

let look = fromPage();
const watching = new Set<() => void>();

/** Takes what the core says and shows it everywhere at once: the page, its title and its icon. An older core sends only the name. */
export function learnLook(said: { name: string; picture?: string | null; logo?: string | null }): void {
  const next: Look = { name: said.name || DEFAULT_NAME, picture: said.picture ?? null, logo: said.logo ?? null };
  if (typeof document !== "undefined") {
    document.title = next.name;
    link("icon")?.setAttribute("href", next.logo ?? DEFAULT_ICON);
    link("apple-touch-icon")?.setAttribute("href", next.logo ?? DEFAULT_TOUCH_ICON);
  }
  if (next.name === look.name && next.picture === look.picture && next.logo === look.logo) return;
  look = next;
  watching.forEach((tell) => tell());
}

export const currentLook = (): Look => look;

export const useLook = (): Look =>
  useSyncExternalStore((tell) => (watching.add(tell), () => watching.delete(tell)), currentLook, currentLook);

/** The app's logo. */
export function Mark({ className = "" }: { className?: string }) {
  const { logo } = useLook();
  return <img className={`${className} ${logo ? "own-logo" : ""}`.trim() || undefined} src={logo ?? DEFAULT_LOGO} alt="" />;
}

/** The agent's face beside its messages: its picture, or the logo when it has none. */
export function Face() {
  const { picture } = useLook();
  return picture ? <img className="own-picture" src={picture} alt="" /> : <Mark />;
}

const SIDE = 512;
const MAX_FILE_MB = 25;
export const PICTURE_TYPES = "image/png,image/jpeg,image/webp,image/gif,image/svg+xml";

/** Where to draw an image in a square: a picture fills it and loses its edges, a logo is shown whole. */
export function placed(width: number, height: number, fill: boolean, side = SIDE): [x: number, y: number, width: number, height: number] {
  const scale = (fill ? Math.max : Math.min)(side / width, side / height);
  const [w, h] = [width * scale, height * scale];
  return [(side - w) / 2, (side - h) / 2, w, h];
}

/**
 * Redraws the chosen file as a small square PNG before it is sent. That leaves behind what a photo says about
 * where it was taken, and turns an SVG into plain pixels: the core refuses SVGs, as they can carry scripts.
 */
export async function squared(file: File, fill: boolean): Promise<Blob> {
  if (file.size > MAX_FILE_MB * 1024 * 1024) throw new Error(`${file.name} is over ${MAX_FILE_MB} MB.`);
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => {
      throw new Error(`${file.name} can't be read as an image. Use a PNG, JPEG, WebP, GIF or SVG.`);
    });
    const canvas = Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE });
    const pen = canvas.getContext("2d")!;
    pen.imageSmoothingQuality = "high";
    // An SVG need not have a size of its own.
    pen.drawImage(image, ...placed(image.naturalWidth || SIDE, image.naturalHeight || SIDE, fill));
    return await new Promise<Blob>((done, fail) => canvas.toBlob((png) => (png ? done(png) : fail(new Error(`${file.name} could not be made into a picture.`))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}
