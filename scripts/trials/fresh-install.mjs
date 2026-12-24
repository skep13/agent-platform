import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANSWER, startStandIn } from "./stand-in-model.mjs";
import { ask, bearer, check, CLI, CORE, environmentFor, finishedTask, freePort, isHealthy, ROOT, runTrial, until, writeConfig } from "./trial.mjs";

const OLLAMA_IN_THE_CONFIG = "http://127.0.0.1:11434/v1";
const HAS_INSTALL_SCRIPT = process.platform !== "win32";
const usesThisCheckout = !HAS_INSTALL_SCRIPT || process.argv.includes("--here");

async function checkoutAsInstall(trial, home, port, modelUrl) {
  for (const built of [CORE, CLI]) check(existsSync(built), `${built} is missing: run npm ci and npm run build first`);
  const env = environmentFor(home, { ANNEX_SERVER: `http://127.0.0.1:${port}`, ANNEX_DATA_DIR: join(home, "data") });
  const workspace = join(home, "annex-files");
  await trial.run("git", ["init", "--quiet", workspace], { env });
  await trial.run("git", ["-C", workspace, "-c", "user.name=Annex", "-c", "user.email=annex@localhost", "commit", "--quiet", "--allow-empty", "-m", "Start"], { env });
  const config = writeConfig(home, port, modelUrl, { tasks: { workspace } });
  return { config, core: [process.execPath, [CORE]], annex: (args) => [process.execPath, [CLI, ...args]], env };
}

function scriptInstall(home) {
  const bin = join(home, ".local/bin");
  return { config: join(home, ".annex/config.yaml"), core: [join(bin, "annex-core"), []], annex: (args) => [join(bin, "annex"), args], env: environmentFor(home) };
}

await runTrial(usesThisCheckout ? "A fresh start from this checkout, in a temporary home folder" : "A fresh install with scripts/install.sh, in a temporary home folder", async (trial) => {
  const home = trial.temporaryFolder();
  const port = await freePort();
  const model = await startStandIn();
  trial.onEnd(model.stop);

  const install = async () => {
    const commit = (await trial.run("git", ["rev-parse", "HEAD"])).trim();
    return trial.run("sh", ["scripts/install.sh", "--ref", commit], { env: environmentFor(home, { ORIEL_REPO: ROOT, ORIEL_PORT: String(port) }) });
  };

  const installed = usesThisCheckout
    ? await trial.step("the build is there, and a config for it is written", () => checkoutAsInstall(trial, home, port, model.url))
    : await trial.step("install.sh installs the last commit, with a private config", async () => {
        check((await install()).includes("Installed."), "the script did not say Installed.");
        const made = scriptInstall(home);
        check((statSync(made.config).mode & 0o077) === 0, "others can read the config");
        const text = readFileSync(made.config, "utf8");
        check(text.includes(OLLAMA_IN_THE_CONFIG), "the config does not name an Ollama on this machine");
        writeFileSync(made.config, text.replace(OLLAMA_IN_THE_CONFIG, model.url));
        return made;
      });
  const annex = (args, options) => {
    const [command, given] = installed.annex(args);
    return trial.run(command, given, { env: installed.env, cwd: home, ...options });
  };
  const start = () => trial.startCore(...installed.core, { home, config: installed.config });

  let core = await trial.step("the core starts and answers", async () => {
    const started = await start();
    check(await isHealthy(started.url), "/api/health does not answer 200");
    return started;
  });
  await trial.step("the page opens, and nothing else does without the token", async () => {
    check((await ask(`${core.url}/`)).text.includes("<html"), "there is no page at /");
    const { status } = await ask(`${core.url}/api/tasks`);
    check(status === 401, `/api/tasks without a token answers ${status}, not 401`);
  });
  await trial.step("annex doctor names the stand-in model and finds nothing to fix but a missing sandbox", async () => {
    const report = await annex(["doctor"], { exitCodes: [0, 1] });
    check(/^ok +Models .*\/stand-in/m.test(report), `the report does not name the model:\n${report}`);
    const faults = report.split("\n").filter((line) => line.startsWith("FIX") && !/^FIX +Sandbox /.test(line));
    check(faults.length === 0, faults.join("\n"));
  });
  await trial.step("a job ends with the stand-in model's answer", async () => {
    const shown = await annex(["start", "What can you do?", "--watch"]);
    check(shown.includes(ANSWER), `the answer is missing:\n${shown}`);
  });
  await trial.step("a first chat gets the stand-in model's answer", async () => {
    const headers = bearer(core.token);
    const made = await ask(`${core.url}/api/chats`, { method: "POST", headers, body: {} });
    check(made.status === 201, `no chat was made: ${made.status} ${made.text}`);
    const address = `${core.url}/api/chats/${JSON.parse(made.text).id}`;
    await ask(`${address}/messages`, { method: "POST", headers, body: { text: "Hello" } });
    await until(async () => (await ask(address, { headers })).text.includes(ANSWER), "the chat got no answer");
  });
  await trial.step("the core stops when it is asked to", async () => {
    await core.stop();
    check(!(await isHealthy(core.url)), "something still answers at its address");
  });
  await trial.step(usesThisCheckout ? "a second start keeps the token and the job" : "an update with install.sh keeps the token and the job", async () => {
    if (!usesThisCheckout) check((await install()).includes("Keeping your config"), "the script did not keep the config");
    const before = core.token;
    core = await start();
    check(core.token === before, "the owner token changed");
    const { tasks } = JSON.parse((await ask(`${core.url}/api/tasks`, { headers: bearer(core.token) })).text);
    check(tasks.length === 1, `${tasks.length} jobs are listed instead of 1`);
    await finishedTask(core.url, core.token, "And after the update?");
    await core.stop();
  });
  if (!usesThisCheckout) await trial.step("uninstall.sh removes the code and the two commands, and leaves only your own files", async () => {
    const uninstall = () => trial.run("sh", ["scripts/uninstall.sh"], { env: installed.env });
    await uninstall();
    check((await uninstall()).includes("Nothing to remove."), "a second run found something to remove");
    const left = [".local/share", ".local/bin"].flatMap((folder) => readdirSync(join(home, folder)));
    check(left.length === 0, `still there: ${left.join(", ")}`);
    check(existsSync(join(home, ".annex/data")), "the data went with the code");
  });
});
