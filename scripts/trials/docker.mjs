import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { ANSWER } from "./stand-in-model.mjs";
import { ask, bearer, check, environmentFor, finishedTask, isHealthy, runTrial, until } from "./trial.mjs";

const name = `annex-trial-${randomBytes(4).toString("hex")}`;
const image = `annex-core:${name}`;
const COMPOSE = ["compose", "-p", name, "-f", "compose.yaml", "-f", "scripts/trials/compose.yaml"];
const TOKEN_FILE = "/var/lib/annex/data/owner-token";

await runTrial(`The Docker image with a stand-in model, as ${name}`, async (trial) => {
  const env = environmentFor(homedir(), { ANNEX_IMAGE: image, ANNEX_PORT: "" });
  const docker = (...args) => trial.run("docker", args, { env });
  const cleanUp = (...args) => trial.run("docker", args, { env, isCleanUp: true });
  const compose = (...args) => docker(...COMPOSE, ...args);
  const address = async () => `http://${(await compose("port", "annex", "4400")).trim()}`;
  const answering = async () => {
    const url = await address();
    await until(() => isHealthy(url), "/api/health does not answer 200");
    return url;
  };
  const readToken = async () => (await compose("exec", "-T", "annex", "cat", TOKEN_FILE)).trim();

  await trial.step("Docker and its compose command are there", () => docker("compose", "version"));
  trial.onEnd(async () => {
    if (await cleanUp("image", "ls", "--quiet", image)) await cleanUp("image", "rm", image);
  }, `the image ${image}`);
  trial.onEnd(() => cleanUp(...COMPOSE, "down", "--volumes", "--remove-orphans"), `containers, networks or volumes of ${name}`);
  await trial.step("the image builds", () => compose("build", "--quiet", "annex"));
  let url = await trial.step("the containers start, and the core answers", async () => {
    await compose("up", "-d", "--no-build");
    return answering();
  });
  await trial.step("the page opens, and nothing else does without the token", async () => {
    check((await ask(`${url}/`)).text.includes("<html"), "there is no page at /");
    const { status } = await ask(`${url}/api/tasks`);
    check(status === 401, `/api/tasks without a token answers ${status}, not 401`);
  });
  const token = await trial.step("the owner token is in the volume", async () => {
    const found = await readToken();
    check(found, "the token file is empty");
    return found;
  });
  const first = await trial.step("a first request gets the stand-in model's answer", async () => {
    await until(async () => {
      const { text } = await ask(`${url}/api/models/refresh`, { method: "POST", headers: bearer(token) });
      return JSON.parse(text).models.some(({ online }) => online);
    }, "the stand-in model is not online");
    const task = await finishedTask(url, token, "What can you do?");
    check(task.result?.includes(ANSWER), `the answer is ${task.result}`);
    return task;
  });
  await trial.step("it stops, and nothing answers any more", async () => {
    await compose("stop");
    check(!(await isHealthy(url)), "something still answers at its address");
  });
  await trial.step("a new container, as an update makes, keeps the token and the request", async () => {
    const before = await compose("ps", "-aq", "annex");
    await compose("up", "-d", "--no-build", "--force-recreate");
    url = await answering();
    check((await compose("ps", "-aq", "annex")) !== before, "it is still the old container");
    check((await readToken()) === token, "the owner token changed");
    const { status } = await ask(`${url}/api/tasks/${first.id}`, { headers: bearer(token) });
    check(status === 200, `the first request answers ${status}, not 200`);
  });
});
