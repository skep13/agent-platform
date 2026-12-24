import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { join } from "node:path";
import { check, pause } from "../trials/trial.mjs";
import { SECRET } from "./story.mjs";

export const VIDEO = { width: 1280, height: 720 };
export const LIMITS = { minSeconds: 60, maxSeconds: 90, maxBytes: 8_000_000 };
const PICTURE_RATE = 15;
const ROUND_MS = 200;
const LONGEST_ROUND_MS = 300;
const FADE_SECONDS = 0.25;
const QUALITY = "23";
const MS_PER_SECOND = 1000;

export async function checkPrograms(trial, programs) {
  for (const program of programs) await trial.run(program, ["-version"]);
}

export const privateWordsOf = (ownerToken) => [
  { what: "the stored secret", words: SECRET.value },
  { what: "the owner token", words: ownerToken },
  { what: "your home folder", words: homedir() },
  { what: "your account's name", words: userInfo().username },
  { what: "this computer's name", words: hostname() },
];

export function refusePrivateWords(shown, privateWords) {
  const found = privateWords.find(({ words }) => shown.toLowerCase().includes(words.toLowerCase()));
  check(!found, `a picture would show ${found?.what}`);
}

export const picturesList = (pictures) => [...pictures, { ...pictures.at(-1), seconds: 0 }].map(({ file, seconds }) => `file '${file}'\nduration ${seconds.toFixed(3)}\n`).join("");

export const lengthOf = (rounds) => rounds.reduce((sum, { seconds }) => sum + seconds, 0);

export function problemWith({ width, height, seconds, bytes }) {
  if (width !== VIDEO.width || height !== VIDEO.height) return `it is ${width} by ${height}, not ${VIDEO.width} by ${VIDEO.height}`;
  if (seconds < LIMITS.minSeconds || seconds > LIMITS.maxSeconds) return `it takes ${seconds.toFixed(1)} seconds, not ${LIMITS.minSeconds} to ${LIMITS.maxSeconds}`;
  return bytes > LIMITS.maxBytes ? `it has ${bytes} bytes, more than ${LIMITS.maxBytes}` : null;
}

const escaped = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

export function stagePage({ tokens, title, text, isCard, views }) {
  const frames = views.map(({ x, y, page: { size } }) => `<i style="left:${x - 1}px;top:${y - 1}px;width:${size.width}px;height:${size.height}px"></i>`).join("");
  return `<!doctype html><style>${tokens}
    body { margin: 0; width: ${VIDEO.width}px; height: ${VIDEO.height}px; background: var(--bg); color: var(--text); font: 25px var(--font); overflow: hidden; }
    i { position: absolute; border: 1px solid var(--line); }
    .words { position: absolute; inset: auto 0 0 0; height: 96px; box-sizing: border-box; padding: 0 32px; display: flex; align-items: center; gap: 32px; background: var(--raised); }
    .words div { flex: 1; }
    p { margin: 3px 0 0; font-size: 18px; color: var(--muted); }
    b { font-weight: 600; }
    small { font-size: 15px; color: var(--accent-text); text-align: right; white-space: pre-line; }
    .card { height: 100%; display: flex; flex-direction: column; justify-content: center; padding: 0 160px; }
    .card b { font-size: 46px; }
    .card p { font-size: 26px; line-height: 1.5; margin-top: 20px; white-space: pre-line; }
  </style>${frames}${isCard ? `<div class="card"><b>${escaped(title)}</b><p>${escaped(text)}</p></div>` : `<div class="words"><div><b>${escaped(title)}</b><p>${escaped(text)}</p></div><small>Stand-in model\nMade-up data</small></div>`}`;
}

export class Film {
  scenes = [];
  encoded = Promise.resolve([]);

  constructor({ trial, folder, stage, tokens, privateWords, ffmpeg }) {
    Object.assign(this, { trial, folder, stage, tokens, privateWords, ffmpeg });
    mkdirSync(folder);
  }

  async scene(name, { title, text = "", views = [], isCard = false }, act) {
    const at = this.scenes.length + 1;
    const scene = { name, views, isCard, rounds: [], stage: join(this.folder, `${at}-stage.png`) };
    this.scenes.push(scene);
    await this.stage.open(`data:text/html;charset=utf-8,${encodeURIComponent(stagePage({ tokens: this.tokens, title, text, isCard, views }))}`);
    writeFileSync(scene.stage, await this.stage.picture());
    await act({
      hold: (seconds) => this.round(scene, seconds),
      film: (work) => this.filmWhile(scene, work),
      tap: (page, place) => this.tap(scene, page, place),
      type: (page, text) => this.type(scene, page, text),
    });
    this.encoded = this.encoded.then(async (parts) => [...parts, await this.part(scene, at)]);
    this.encoded.catch(() => undefined);
  }

  async round(scene, seconds) {
    const at = scene.rounds.length;
    const files = await Promise.all(scene.views.map(async ({ page }, view) => {
      refusePrivateWords(await page.words(), this.privateWords);
      const file = join(this.folder, `${this.scenes.length}-${view}-${String(at).padStart(3, "0")}.png`);
      writeFileSync(file, await page.picture());
      return file;
    }));
    scene.rounds.push({ files, seconds });
  }

  async filmWhile(scene, work) {
    let isOver = false;
    const working = Promise.resolve(work()).finally(() => (isOver = true));
    working.catch(() => undefined);
    while (!isOver) {
      const from = performance.now();
      await this.round(scene, 0);
      await pause(Math.max(0, ROUND_MS - (performance.now() - from)));
      scene.rounds.at(-1).seconds = Math.min(performance.now() - from, LONGEST_ROUND_MS) / MS_PER_SECOND;
    }
    return working;
  }

  async tap(scene, page, place) {
    await page.point(place);
    await this.round(scene, 0.9);
    await page.hidePointer();
    await page.click(place);
  }

  async type(scene, page, text) {
    for (const word of text.match(/\S+\s*/g)) {
      await page.type(word);
      await this.round(scene, 0.14);
    }
  }

  async join(output) {
    const list = join(this.folder, "parts.txt");
    writeFileSync(list, (await this.encoded).map((file) => `file '${file}'\n`).join(""));
    await this.trial.run(this.ffmpeg, ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-map_metadata", "-1", "-movflags", "+faststart", output]);
  }

  async part({ views, rounds, stage, isCard }, number) {
    const length = lengthOf(rounds);
    const lists = views.map((_, view) => {
      const list = join(this.folder, `${number}-${view}.txt`);
      writeFileSync(list, picturesList(rounds.map(({ files, seconds }) => ({ file: files[view], seconds }))));
      return list;
    });
    const placed = views.map(({ x, y }, view) => `[on${view}][${view + 1}:v]overlay=${x}:${y}[on${view + 1}];`).join("");
    const fade = isCard ? `fade=t=in:d=${FADE_SECONDS},fade=t=out:st=${(length - FADE_SECONDS).toFixed(3)}:d=${FADE_SECONDS},` : "";
    const filter = `[0:v]null[on0];${placed}[on${views.length}]${fade}format=yuv420p[whole]`;
    const file = join(this.folder, `${number}.mp4`);
    await this.trial.run(this.ffmpeg, ["-y", "-v", "error", "-loop", "1", "-framerate", String(PICTURE_RATE), "-i", stage, ...lists.flatMap((list) => ["-f", "concat", "-safe", "0", "-i", list]), "-filter_complex", filter, "-map", "[whole]", "-t", length.toFixed(3), "-r", String(PICTURE_RATE), "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-crf", QUALITY, "-threads", "2", file]);
    return file;
  }
}

export async function lookAt(trial, ffprobe, file) {
  const { streams: [{ width, height }], format } = JSON.parse(await trial.run(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", file]));
  return { width, height, seconds: Number(format.duration), bytes: statSync(file).size };
}

export const tokensOf = (file) => readFileSync(file, "utf8").replace(/@media[\s\S]*$/, "");
