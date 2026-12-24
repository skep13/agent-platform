import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { chatTurn } from "../../core/src/llm.js";

const SCRIPTS = fileURLToPath(new URL("../../../scripts", import.meta.url));
const load = (file: string) => import(/* @vite-ignore */ pathToFileURL(join(SCRIPTS, file)).href);
const top = mkdtempSync(join(tmpdir(), "annex-demo-video-"));
afterAll(() => rmSync(top, { recursive: true, force: true }));

describe("the demo video", () => {
  it("takes no picture of a page that shows a private word, in any case", async () => {
    const { Film } = await load("demo-video/film.mjs");
    const film = new Film({ folder: join(top, "film"), privateWords: [{ what: "this computer's name", words: "Kitchen-PC" }] });
    const scene = (words: string) => ({ rounds: [], views: [{ page: { words: async () => words, picture } }] });
    const picture = vi.fn(async () => Buffer.from("x"));
    await expect(film.round(scene("on kitchen-pc now"), 1)).rejects.toThrow("a picture would show this computer's name");
    expect(picture).not.toHaveBeenCalled();
    expect(readdirSync(join(top, "film"))).toEqual([]);
    await film.round(scene("nothing of it"), 1);
    expect(readdirSync(join(top, "film"))).toHaveLength(1);
  });

  it("counts the key, the owner's token and the names of this computer as private words", async () => {
    const { privateWordsOf, refusePrivateWords } = await load("demo-video/film.mjs");
    const { SECRET } = await load("demo-video/story.mjs");
    const shows = (words: string) => () => refusePrivateWords(`before ${words} after`, privateWordsOf("0wner-t0ken"));
    expect(shows("0wner-t0ken")).toThrow("a picture would show the owner token");
    expect(shows(SECRET.value)).toThrow("a picture would show the stored secret");
    expect(privateWordsOf("0wner-t0ken").slice(2).map(({ words }: { words: string }) => words)).toEqual([homedir(), userInfo().username, hostname()]);
  });

  it("says that ffmpeg is missing before it does anything else", () => {
    const { status, stdout } = spawnSync(process.execPath, [join(SCRIPTS, "demo-video/make.mjs"), join(top, "never.mp4")], { encoding: "utf8", env: { PATH: top, SystemRoot: process.env.SystemRoot } });
    expect(status).toBe(1);
    expect(stdout.split("\n").slice(1, 3)).toEqual(["FAIL  ffmpeg and ffprobe are there", expect.stringContaining("ffmpeg could not be started")]);
  });

  it("asks for each program it needs, the last one too", async () => {
    const { checkPrograms } = await load("demo-video/film.mjs");
    const run = async (program: string) => {
      if (program === "ffprobe") throw new Error("ffprobe could not be started");
    };
    await expect(checkPrograms({ run }, ["ffmpeg", "ffprobe"])).rejects.toThrow("ffprobe could not be started");
    await checkPrograms({ run }, ["ffmpeg"]);
  });

  it.skipIf(process.platform === "win32")("gives Chrome a temporary folder inside its own, so that nothing of it is left elsewhere", async () => {
    const [{ startChrome }, { freePort }] = await Promise.all([load("demo-video/chrome.mjs"), load("trials/trial.mjs")]);
    const [home, elsewhere] = [join(top, "home"), join(top, "elsewhere")];
    for (const folder of [home, elsewhere]) mkdirSync(folder);
    vi.stubEnv("TMPDIR", elsewhere);
    const program = join(top, "chrome.sh");
    writeFileSync(program, `#!/bin/sh\nfor folder in "$TMPDIR" "\${TEMP:-$TMPDIR}" "\${TMP:-$TMPDIR}"; do : > "$folder/com.google.Chrome.x"; done\nmkdir "$HOME/chrome"\nprintf '${await freePort()}\\n/x' > "$HOME/chrome/DevToolsActivePort"\nexec sleep 60\n`, { mode: 0o755 });
    const endings: (() => Promise<void>)[] = [];
    try {
      await expect(startChrome({ onEnd: (ending: () => Promise<void>) => endings.push(ending) }, program, home)).rejects.toThrow("Chrome does not take a connection");
    } finally {
      for (const ending of endings) await ending();
      vi.unstubAllEnvs();
    }
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(readdirSync(join(home, "tmp"))).toEqual(["com.google.Chrome.x"]);
  });

  it("says on every scene that the model is a stand-in and the data made up", async () => {
    const { stagePage } = await load("demo-video/film.mjs");
    expect(stagePage({ tokens: "", title: "A <b>", text: "", views: [] })).toMatch(/A &lt;b>[\s\S]*Stand-in model\nMade-up data/);
  });

  it("is refused at another size, too short, too long or too heavy", async () => {
    const { problemWith } = await load("demo-video/film.mjs");
    const good = { width: 1280, height: 720, seconds: 80, bytes: 1_000_000 };
    expect(problemWith(good)).toBeNull();
    for (const wrong of [{ width: 1920 }, { height: 1080 }, { seconds: 59 }, { seconds: 91 }, { bytes: 8_000_001 }]) expect(problemWith({ ...good, ...wrong }), JSON.stringify(wrong)).not.toBeNull();
  });

  it("has a stand-in model whose tool calls keep their place and their id, in one piece or as a stream", async () => {
    const { startStandIn } = await load("trials/stand-in-model.mjs");
    const calls = ["read_file", "todo_write"].map((name, i) => ({ id: `call-7-${i}`, type: "function", function: { name, arguments: `{"n":${i}}` } }));
    const model = await startStandIn({ answerWith: () => ({ content: "", tool_calls: calls }) });
    try {
      for (const onText of [undefined, () => undefined]) {
        const { toolCalls } = await chatTurn({ provider: { id: "local", baseUrl: model.url }, model: "stand-in", messages: [{ role: "user", content: "Go" }], tools: [{ name: "read_file", description: "", parameters: { type: "object" } }], onText });
        expect(toolCalls).toEqual([{ id: "call-7-0", name: "read_file", arguments: '{"n":0}' }, { id: "call-7-1", name: "todo_write", arguments: '{"n":1}' }]);
      }
    } finally {
      model.stop();
    }
  });

  it("has a stand-in model that asks for one step after the other through the core's own client, and answers the rest as before", async () => {
    const [{ ANSWER, startStandIn }, { followScript, CART_JOB, OLD_FILE }] = await Promise.all([load("trials/stand-in-model.mjs"), load("demo-video/story.mjs")]);
    const model = await startStandIn({ answerWith: followScript });
    try {
      const turn = (content: string, turnsBefore = 0, onText?: (text: string) => void) =>
        chatTurn({
          provider: { id: "local", baseUrl: model.url },
          model: "stand-in",
          messages: [{ role: "user", content }, ...Array.from({ length: turnsBefore }, () => ({ role: "assistant" as const, content: "x" }))],
          onText,
          tools: [{ name: "run_command", description: "", parameters: { type: "object" } }],
        });
      const [first, asksToRemove, other] = await Promise.all([turn(CART_JOB), turn(CART_JOB, 5, () => undefined), turn("Hi")]);
      expect(first.toolCalls.map(({ name }) => name)).toEqual(["todo_write"]);
      expect([...first.toolCalls, ...asksToRemove.toolCalls].map(({ id }) => id)).toEqual(["call-0-0", "call-5-0"]);
      expect(asksToRemove.toolCalls.map((call) => JSON.parse(call.arguments))).toEqual([{ command: `rm ${OLD_FILE}` }]);
      expect(other).toMatchObject({ content: ANSWER, toolCalls: [] });
    } finally {
      model.stop();
    }
  });
});
