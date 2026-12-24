import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { startStandIn } from "../trials/stand-in-model.mjs";
import { ask, bearer, check, CLI, CORE, environmentFor, ROOT, runTrial, until, writeConfig } from "../trials/trial.mjs";
import { startChrome } from "./chrome.mjs";
import { checkPrograms, Film, lookAt, problemWith, tokensOf, VIDEO } from "./film.mjs";
import { CART, CART_JOB, followScript, OLD_FILE, SECRET, SHOP, STOCK_JOB, writeShop, writeStockProgram } from "./story.mjs";

const output = resolve(process.argv[2] ?? "demo.mp4");
const FFMPEG = "ffmpeg";
const FFPROBE = "ffprobe";
const WIDE = { width: VIDEO.width, height: 624 };
const PHONE = { width: 360, height: 600 };
const BESIDE = { width: 800, height: 600 };

await runTrial("The demo video, from a real core with a stand-in model and made-up data", async (trial) => {
  await trial.step(`${FFMPEG} and ${FFPROBE} are there`, () => checkPrograms(trial, [FFMPEG, FFPROBE]));

  const home = trial.temporaryFolder();
  const shop = join(home, SHOP);
  const bin = join(home, "bin");
  const git = (...args) => trial.run("git", ["-C", shop, ...args], { env: environmentFor(home) });

  const { core, name } = await trial.step("a core starts, with a made-up shop to work on", async () => {
    check(existsSync(CORE) && existsSync(CLI), "nothing is built: run npm ci and npm run build first");
    writeShop(shop);
    writeStockProgram(bin);
    process.env.PATH = [bin, process.env.PATH].join(delimiter);
    await git("init", "-q", "-b", "main");
    await git("config", "user.name", "Tea shop");
    await git("config", "user.email", "shop@example.com");
    await git("add", ".");
    await git("commit", "-q", "-m", "The shop");
    const model = await startStandIn({ answerWith: followScript });
    trial.onEnd(model.stop);
    const config = writeConfig(home, 0, "", { providers: [{ id: "local", baseUrl: model.url }], tasks: { workspace: shop } });
    const started = await trial.startCore(process.execPath, [CORE], { home, config });
    await until(async () => JSON.parse((await ask(`${started.url}/api/models`, { headers: bearer(started.token) })).text).models.some(({ online }) => online), "the stand-in model is not online");
    return { core: started, name: JSON.parse((await ask(`${started.url}/api/info`, { headers: bearer(started.token) })).text).name };
  });
  const annex = (...args) => trial.run(process.execPath, [CLI, ...args], { cwd: shop, env: environmentFor(home, { ANNEX_SERVER: core.url, ANNEX_DATA_DIR: join(home, "data") }) });
  const inShop = (file) => join(shop, file);

  const { film, desk, phone, beside } = await trial.step("Chrome starts, and signs in", async () => {
    const { findChrome } = await import(pathToFileURL(join(ROOT, "packages/core/dist/browser.js")).href);
    const program = findChrome();
    check(program, "there is no Chrome or Chromium (set ANNEX_BROWSER to its path)");
    const newPage = await startChrome(trial, program, home);
    const signedIn = async (size, hash, options) => {
      const page = await newPage(size, options);
      await page.open(`${core.url}/#login=${core.token}`);
      await until(() => page.evaluate(`!location.hash && fetch("/api/info").then((reply) => reply.ok)`), "the page did not sign in");
      await page.evaluate(`void (location.hash = ${JSON.stringify(hash)})`);
      return page;
    };
    const privateWords = [
      { what: "the stored secret", words: SECRET.value },
      { what: "the owner token", words: core.token },
      { what: "your home folder", words: homedir() },
      { what: "your account's name", words: userInfo().username },
      { what: "this computer's name", words: hostname() },
    ];
    const [stage, desk, phone, beside] = await Promise.all([newPage(VIDEO), signedIn(WIDE, ""), signedIn(PHONE, "#phone", { isPhone: true }), signedIn(BESIDE, "#tasks")]);
    return { desk, phone, beside, film: new Film({ trial, folder: join(home, "film"), stage, tokens: tokensOf(join(ROOT, "brand/tokens.css")), privateWords, ffmpeg: FFMPEG }) };
  });
  const command = async (text) => {
    await desk.click(await desk.placeOf(".tc-composer textarea"));
    await desk.type(text);
    await desk.shows(text);
    await desk.enter();
  };
  const wide = [{ page: desk, x: 0, y: 0 }];

  await trial.step("scene: what this is", () => film.scene("title", { isCard: true, title: name, text: "An AI agent that runs on your own computer.\nThis is the real app. The model is a stand-in that follows a script, and the shop, its code and the key are made up." }, ({ hold }) => hold(5)));

  await trial.step("scene: a job is given", async () => {
    await command("/code");
    await desk.shows(`${SHOP} · annex/`);
    await film.scene("job", { title: "Give it a job", text: `${name} works in its own copy of your project.`, views: wide }, async ({ hold, type, tap }) => {
      await hold(1.5);
      await type(desk, CART_JOB);
      await hold(1.5);
      await tap(desk, await desk.placeOf("button[aria-label=Send]"));
    });
  });

  await trial.step("scene: its plan, and the question before it removes a file", () => film.scene("question", { title: "It shows its plan, and asks before it removes a file", text: "Commands that are not on the allowed list wait for you.", views: wide }, async ({ hold, film: filmWhile, tap }) => {
    await filmWhile(() => desk.shows(`rm ${OLD_FILE}`));
    const allow = await desk.placeOf(".ask button", "Allow once");
    await hold(5);
    await tap(desk, allow);
    await filmWhile(() => desk.shows(`Ran rm ${OLD_FILE}`));
  }));

  await trial.step("scene: the tests", () => film.scene("tests", { title: "It runs the tests, and says what it did", text: "Every step stays in the chat, with its output.", views: wide }, async ({ hold, film: filmWhile, tap }) => {
    await filmWhile(() => desk.shows("Both tests pass."));
    await desk.shows("changed");
    await hold(3);
    await tap(desk, await desk.placeOf("summary, button", "node --test"));
    await desk.shows("pass 2");
    await hold(3.5);
    await desk.click(await desk.placeOf("summary, button", "node --test"));
    await desk.scroll(".tc-scroll", "end");
  }));

  await trial.step("scene: the changes, before they are applied", () => film.scene("diff", { title: "Read the changes before they reach your project", text: "Until you apply them, your own files stay as they were.", views: wide }, async ({ hold, tap }) => {
    await tap(desk, await desk.placeOf("button.chip", "changed"));
    await desk.shows("Undo last");
    await desk.scroll(".tc-scroll", "end");
    await hold(4);
    await desk.scroll(".drawer", "end");
    await hold(3);
    await desk.scroll(".drawer", "start");
    check(existsSync(inShop(OLD_FILE)) && readFileSync(inShop(CART), "utf8").includes("bags - sale;"), "the project was changed before anything was applied");
    await tap(desk, await desk.placeOf(".drawer button", "Apply"));
  }));

  await trial.step("scene: the result", () => film.scene("result", { title: "Applied: the fix is in the project", text: "The new test is there too, and the old file is gone.", views: wide }, async ({ hold }) => {
    await desk.shows("Applied.");
    await desk.evaluate(`document.querySelector(".drawer header button").click()`);
    await desk.scroll(".tc-scroll", "end");
    check(!existsSync(inShop(OLD_FILE)) && readFileSync(inShop(CART), "utf8").includes("(1 - sale);"), "the changes did not reach the project");
    await hold(5);
  }));

  await trial.step("scene: a secret is stored", async () => {
    await annex("project", "new", SHOP, "--repo", SHOP);
    await command("/secrets");
    await desk.shows("Value, needed again for every change");
    await desk.scroll(".tc-scroll", "end");
    const fill = async (label, text) => {
      await desk.click(await desk.placeOf(".secrets label", label));
      await desk.type(text);
    };
    await film.scene("secret", { title: "Store a key by name", text: "The agent can use it, but only ever sees its name. You are asked each time.", views: wide }, async ({ hold, tap }) => {
      await fill("Name", SECRET.name);
      await hold(1);
      await fill("Value", SECRET.value);
      await hold(2);
      await fill("Programs", SECRET.program);
      await fill("Variable", SECRET.env);
      await fill("Projects", SHOP);
      await desk.click(await desk.placeOf(".secrets label", "I know these programs"));
      await hold(1.5);
      await tap(desk, await desk.placeOf(".secrets form button", "Save"));
      await desk.shows(`Handed to ${SECRET.program}`);
      await desk.scroll(".drawer", "start");
      await hold(4);
    });
  });

  await trial.step("scene: the phone answers", async () => {
    const jobInTheTerminal = annex("code", STOCK_JOB, "--project", SHOP);
    jobInTheTerminal.catch(() => undefined);
    await beside.click(await beside.placeOf(".tasklist button", STOCK_JOB));
    await phone.shows(`use secret ${SECRET.name}`);
    await beside.shows(`use secret ${SECRET.name}`);
    const both = [{ page: phone, x: 40, y: 12 }, { page: beside, x: 440, y: 12 }];
    await film.scene("phone", { title: "Answer from your phone", text: "A job from the terminal wants to use the key. Left: the phone page. Right: the same job on the computer.", views: both }, async ({ hold, film: filmWhile, tap }) => {
      await hold(4);
      const approve = await phone.placeOf("button", "Approve once");
      await hold(4);
      await tap(phone, approve);
      await filmWhile(() => beside.shows("Jasmine runs low"));
      await hold(3);
    });
    await film.scene("timeline", { title: "The key was used, and only its name is shown", text: "The timeline says who allowed it and what ran.", views: both }, async ({ hold }) => {
      await beside.placeOf(".step", `Used the secret ${SECRET.name}`);
      await hold(5);
    });
    const said = await jobInTheTerminal;
    check(!said.includes(SECRET.value) && said.includes("Jasmine runs low"), "the terminal does not show the answer, or shows the secret");
  });

  await trial.step("scene: the end", () => film.scene("end", { isCard: true, title: "Your computer, your models, your word", text: `${name} is free and open source, and still in development.\nThe model in this video was a stand-in, and the data was made up.` }, ({ hold }) => hold(5)));

  await trial.step(`ffmpeg joins the pictures into ${output}`, async () => {
    mkdirSync(dirname(output), { recursive: true });
    await film.join(output);
    const made = await lookAt(trial, FFPROBE, output);
    const problem = problemWith(made);
    check(!problem, problem);
    console.log(`      ${made.seconds.toFixed(1)} seconds, ${(made.bytes / 1_000_000).toFixed(1)} MB`);
  });
});
