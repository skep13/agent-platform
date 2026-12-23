import { existsSync } from "node:fs";
import { join } from "node:path";
import { ANSWER, startStandIn } from "./stand-in-model.mjs";
import { ask, bearer, check, CLI, CORE, environmentFor, finishedTask, runTrial, writeConfig } from "./trial.mjs";

const PUBLIC_NAME = "annex.example.com";
const THROUGH_THE_TUNNEL = { host: PUBLIC_NAME, "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" };
const APP_FILES = ["/", "/manifest.webmanifest", "/sw.js", "/icon-192.png", "/icon-512.png"];

await runTrial("A share link and the phone app, asked for the way a tunnel asks", async (trial) => {
  const home = trial.temporaryFolder();
  const model = await startStandIn();
  trial.onEnd(model.stop);
  const core = await trial.step(`a core that also answers to ${PUBLIC_NAME} starts`, async () => {
    check(existsSync(CORE) && existsSync(CLI), "nothing is built: run npm ci and npm run build first");
    return trial.startCore(process.execPath, [CORE], { home, config: writeConfig(home, 0, model.url, { server: { allowedHosts: [PUBLIC_NAME] } }) });
  });
  const annex = (...args) => trial.run(process.execPath, [CLI, ...args], { cwd: home, env: environmentFor(home, { ANNEX_SERVER: core.url, ANNEX_DATA_DIR: join(home, "data") }) });
  const outside = (path, { headers = {}, ...options } = {}) => ask(`${core.url}${path}`, { ...options, headers: { ...THROUGH_THE_TUNNEL, ...headers } });

  const link = await trial.step("annex share makes a link under the public name", async () => {
    const task = await finishedTask(core.url, core.token, "What can you do?");
    const made = await annex("share", task.id, "--yes", "--days", "1");
    const [, id] = /^Made link (\S+)/m.exec(made) ?? [];
    const url = made.trim().split("\n").at(-1);
    check(id && url.startsWith(`https://${PUBLIC_NAME}/api/shared/`), `there is no such link:\n${made}`);
    return { id, path: new URL(url).pathname };
  });
  await trial.step("the link opens from outside without signing in, and nothing else does", async () => {
    const shared = await outside(link.path);
    check(shared.status === 200 && shared.text.includes(ANSWER), `the link answers ${shared.status} without the answer`);
    const { status } = await outside("/api/tasks");
    check(status === 401, `/api/tasks answers ${status}, not 401`);
  });
  await trial.step("a name that is not on the list is refused", async () => {
    const { status } = await outside(link.path, { headers: { host: "other.example.com" } });
    check(status === 403, `it answers ${status}, not 403`);
  });
  await trial.step("a revoked link opens nothing", async () => {
    await annex("unshare", link.id);
    const { status } = await outside(link.path);
    check(status === 404, `it answers ${status}, not 404`);
  });

  await trial.step("the phone app's files open before signing in", async () => {
    for (const file of APP_FILES) {
      const { status } = await outside(file);
      check(status === 200, `${file} answers ${status}, not 200`);
    }
  });
  const signIn = (token) => outside("/api/login", { method: "POST", body: { token } });
  await trial.step("a wrong token does not sign the phone in", async () => {
    const { status } = await signIn("wrong");
    check(status === 401, `it answers ${status}, not 401`);
  });
  const cookieOf = async (token) => {
    const reply = await signIn(token);
    const [cookie = ""] = reply.headers["set-cookie"] ?? [];
    check(/; *HttpOnly/i.test(cookie) && /; *Secure/i.test(cookie), `no HttpOnly and Secure cookie came with ${reply.status}`);
    return { cookie: cookie.split(";")[0] };
  };
  await trial.step("the owner token signs the phone in, and its cookie shows the jobs", async () => {
    const { status } = await outside("/api/tasks", { headers: await cookieOf(core.token) });
    check(status === 200, `/api/tasks answers ${status}, not 200`);
  });
  await trial.step("a named token signs in too, cannot turn on notifications, and ends when it is revoked", async () => {
    const { token } = JSON.parse((await ask(`${core.url}/api/tokens`, { method: "POST", headers: bearer(core.token), body: { name: "phone" } })).text);
    const headers = await cookieOf(token);
    const push = await outside("/api/push/public-key", { headers });
    check(push.status === 403, `notifications answer ${push.status}, not 403`);
    await annex("token", "revoke", "phone");
    const { status } = await outside("/api/tasks", { headers });
    check(status === 401, `after revoking it answers ${status}, not 401`);
  });
});
