import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runAgent } from "../src/agent.js";
import { consentTo } from "../src/cloud-consent.js";
import { normalizeConfig } from "../src/config.js";
import { Guard, type Job } from "../src/guard.js";
import type { AgentMessage, ChatFn, TurnFn, TurnRequest } from "../src/llm.js";
import { HIDDEN_SECRET, maskSecrets } from "../src/mask.js";
import { Registry } from "../src/registry.js";

const fake = (prefix: string, length: number) => prefix + "a1B2c3D4e5".repeat(20).slice(0, length);
const PEM = (kind: string) => `-----BEGIN ${kind}PRIVATE KEY-----\n${fake("MII", 60)}\n${fake("", 64)}\n-----END ${kind}PRIVATE KEY-----`;

describe("finding secrets in text", () => {
  it.each([
    fake("ghp_", 36), fake("github_pat_", 40), fake("glpat-", 20), fake("sk-ant-", 40), fake("sk-proj-", 40), fake("AIza", 35), fake("xoxb-", 30), fake("npm_", 36), fake("hf_", 34), fake("sk_live_", 24),
    `SG.${fake("", 22)}.${fake("", 43)}`, `GOCSPX-${fake("", 28)}`, `hvs.${fake("", 24)}`, `AGE-SECRET-KEY-1${"QPZRY9X8GF".repeat(6).slice(0, 58)}`, `M${fake("", 23)}.${fake("", 6)}.${fake("", 38)}`,
    `AKIA${"A1B2".repeat(4)}`, `${fake("eyJ", 20)}.${fake("eyJ", 30)}.${fake("", 30)}`, `123456789:${fake("", 35)}`, PEM(""), PEM("RSA "), PEM("OPENSSH "),
  ])("hides %s wherever it stands", (secret) => {
    for (const around of [(s: string) => s, (s: string) => `see "${s}", then`, (s: string) => `12\tkey: ${s}\n13\tnext`]) {
      const masked = maskSecrets(around(secret));
      expect(masked).toBe(around(HIDDEN_SECRET));
    }
  });

  it.each([
    ["DB_PASSWORD=correcthorse", `DB_PASSWORD=${HIDDEN_SECRET}`],
    ["export API_TOKEN='abc def ghi'", `export API_TOKEN='${HIDDEN_SECRET}'`],
    ["3\tCLIENT_SECRET=\"p4ssw0rd!\"\n4\tPORT=8080", `3\tCLIENT_SECRET="${HIDDEN_SECRET}"\n4\tPORT=8080`],
    ["password: hunter22x", `password: ${HIDDEN_SECRET}`],
    ['{"apiKey": "zx81spectrum", "port": 1}', `{"apiKey": "${HIDDEN_SECRET}", "port": 1}`],
    ["postgres://app:s3cr3t@db/main", `postgres://app:${HIDDEN_SECRET}@db/main`],
    ["Authorization: Bearer abcdef0123456789abcd", `Authorization: Bearer ${HIDDEN_SECRET}`],
    ["db_password=correcthorse\nport=1", `db_password=${HIDDEN_SECRET}\nport=1`],
    ["1\tspring.datasource.password=correcthorse\n2\tport=1", `1\tspring.datasource.password=${HIDDEN_SECRET}\n2\tport=1`],
    ["host=db user=app password=hunter22 port=1", `host=db user=app password=${HIDDEN_SECRET} port=1`],
    ["GET /a?access_token=a1b2c3d4&page=2", `GET /a?access_token=${HIDDEN_SECRET}&page=2`],
    ["DB_PASSWORD = hunter22x", `DB_PASSWORD = ${HIDDEN_SECRET}`],
    ["[client]\nuser = app\npassword = correcthorse", `[client]\nuser = app\npassword = ${HIDDEN_SECRET}`],
    ["mysqldump --password=correcthorse shop", `mysqldump --password=${HIDDEN_SECRET} shop`],
    ["deploy --api-key a1b2c3d4 --verbose", `deploy --api-key ${HIDDEN_SECRET} --verbose`],
    ["//registry.npmjs.org/:_authToken=0f1e-legacy-token", `//registry.npmjs.org/:_authToken=${HIDDEN_SECRET}`],
    ["_auth = dXNlcjpwYXNz", `_auth = ${HIDDEN_SECRET}`],
    [`[default]\naws_access_key_id = AKIA${"A1B2".repeat(4)}\naws_secret_access_key = ${fake("a/B+", 36)}`, `[default]\naws_access_key_id = ${HIDDEN_SECRET}\naws_secret_access_key = ${HIDDEN_SECRET}`],
    ['{\\"apiKey\\": \\"zx81spectrum\\", \\"port\\": 1}', `{\\"apiKey\\": \\"${HIDDEN_SECRET}\\", \\"port\\": 1}`],
    ['"{\\\\\\"token\\\\\\":\\\\\\"zx81spectrum\\\\\\"}"', `"{\\\\\\"token\\\\\\":\\\\\\"${HIDDEN_SECRET}\\\\\\"}"`],
    ['"A_TOKEN=correcthorse\\nPORT=1"', `"A_TOKEN=${HIDDEN_SECRET}\\nPORT=1"`],
    [`https://hooks.slack.com/services/${["T0A", "B0B", fake("", 24)].join("/")}`, `https://hooks.slack.com/services/${HIDDEN_SECRET}`],
    [`https://discord.com/api/webhooks/123456789012345678/${fake("", 68)}`, `https://discord.com/api/webhooks/${HIDDEN_SECRET}`],
    ["machine api.example.com login bob password pw", `machine api.example.com login bob password ${HIDDEN_SECRET}`],
    ["1\tmachine api.example.com\n2\t  login bob\n3\t  password correct\n4\tmachine b", `1\tmachine api.example.com\n2\t  login bob\n3\t  password ${HIDDEN_SECRET}\n4\tmachine b`],
    ["curl -s -u bob:correct https://example.com/a", `curl -s -u bob:${HIDDEN_SECRET} https://example.com/a`],
    ['curl https://example.com \\\n  --user "bob:correct"', `curl https://example.com \\\n  --user "bob:${HIDDEN_SECRET}"`],
  ])("hides the value and keeps the name in %s", (text, masked) => {
    expect(maskSecrets(text)).toBe(masked);
    expect(maskSecrets(masked)).toBe(masked);
  });

  it("leaves ordinary code and settings as they are", () => {
    const plain = [
      "const token = readToken(config2);", "password: string;", "apiKeyEnv: OPENROUTER_API_KEY", "maxTokens: 4096", 'type="password" name="password"', "TOKEN=${GITHUB_TOKEN2}", "API_KEY=$API_KEY2", "API_KEY=",
      "tokens = 1234567890", "https://example.org:8443/a@b", "sha256-a1b2c3d4e5", "token: process.env.TOKEN2", "skip-this-one-please-it-is-long", "the secret: patience and 2 cups",
    ].join("\n");
    expect(maskSecrets(plain)).toBe(plain);
  });

  it("hides a private key without its end, and not what follows it", () => {
    const body = `${fake("MII", 64)}\n${fake("", 64)}`;
    expect(maskSecrets(`a\n-----BEGIN PRIVATE KEY-----\n${body}\n\nconst port = 8080;\n`)).toBe(`a\n${HIDDEN_SECRET}\n\nconst port = 8080;\n`);
    expect(maskSecrets(`"-----BEGIN RSA PRIVATE KEY-----\\n${body.replace("\n", "\\n")}\\n-----END RSA PRIVATE KEY-----\\n", "port": 1`)).toBe(`"${HIDDEN_SECRET}\\n", "port": 1`);
    expect(maskSecrets(`1\t-----BEGIN PRIVATE KEY-----\n2\t${body.replace("\n", "\n3\t")}\n4\tc2hvcnQ=\n5\t-----END PRIVATE KEY-----\n6\tnext`)).toBe(`1\t${HIDDEN_SECRET}\n6\tnext`);
    const code = ['const BEGIN = "-----BEGIN PRIVATE KEY-----";', "export const isKey = (text: string) => text.startsWith(BEGIN);", 'const pem = ["-----BEGIN PRIVATE KEY-----", body, "-----END PRIVATE KEY-----"].join("\\n");', "# -----BEGIN PRIVATE KEY-----", "run();"].join("\n");
    expect(maskSecrets(code)).toBe(code);
  });

  it("leaves real source files as they are", () => {
    const here = fileURLToPath(new URL("../src/", import.meta.url));
    const files = readdirSync(here).filter((name) => name.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(50);
    const numbered = (text: string) => text.split("\n").map((line, i) => `${i + 1}\t${line}`).join("\n");
    const changed = files.filter((name) => {
      const text = readFileSync(join(here, name), "utf8");
      return [text, numbered(text), JSON.stringify(text)].some((form) => maskSecrets(form) !== form);
    });
    expect(changed).toEqual([]);
  });

  it("leaves hashes and code that only names a secret as they are", () => {
    const plain = [
      "[tool.black]", "integrity: sha512-9Wk0yUwpTJJLyk0yJ8Hh4T3YzgLyIuYbQ1mE1rJc0VxGqA==", "commit 3f9a0c1d2e4b5a6c7d8e9f00112233445566778", '"tokenHash": "9b74c9897bac770ffc029102a200c5de"', '"auth-token": "^4.0.0-rc1"',
      "def connect(user=None, password=None, token=None):", "    password=password", "    token=token2", "client = Client(api_key=settings.api_key2, token=token1)", "        self._token = None", "PASSWORD = os.environ['DB_PASSWORD2']",
      "API_KEY = DEFAULT_KEY_2", "access_token = response.token2", "password: users[2]", "if (a.token === b2.token2) return;", "--password=PASSWORD", "--token=$TOKEN2", "--max-token=4096", "--secret=id=npmrc2", "grant_type=password",
      '"token": "https://oauth2.example.com/token"', "the machine learning password is 12 long", "curl -u $USER:$PASS2 https://example.com", "secret=/run/secrets/db2", "SG.md and s.length",
    ].join("\n");
    expect(maskSecrets(plain)).toBe(plain);
  });

  it("keeps an edit usable: the lines around a hidden value are the file's own", () => {
    const file = "# settings\ndb_host=localhost\ndb_password=correcthorse\ndb_port=5432\n";
    expect(maskSecrets(file).replace(HIDDEN_SECRET, "correcthorse")).toBe(file);
  });

  it("stays fast on long text without a secret", () => {
    const started = Date.now();
    for (const piece of ["a", "eyJ", "-----BEGIN PRIVATE", "password", "sk-", "1", "://a:", "A_", "curl ", "curl -u ", "machine a login b ", "-----BEGIN PRIVATE KEY-----\n", "token=", " token=", "--token ", "\\\\", "[a]\n", "1\t", " \n", "a_token = b\n", "M.", "https://hooks.slack.com/services/"]) maskSecrets(piece.repeat(200_000 / piece.length));
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

const SECRET = fake("ghp_", 36);

async function guarded() {
  const config = normalizeConfig({
    providers: [{ id: "home", baseUrl: "http://home.test/v1", data: "local-only" }, { id: "private", baseUrl: "http://private.test/v1", data: "no-training" }, { id: "cloud", baseUrl: "http://cloud.test/v1" }],
  });
  const registry = new Registry(config, async () => ["m"]);
  await registry.refresh();
  const guard = new Guard(() => registry.list(), config, null);
  const job: Job = { data: "allow", by: "owner", ref: "t" };
  const providerOf = (id: string) => config.providers.find((p) => p.id === id)!;
  return { guard, job, providerOf };
}

describe("what a cloud model is sent", () => {
  const history: AgentMessage[] = [
    { role: "system", content: `note ${SECRET}` },
    { role: "user", content: `file: ${SECRET}` },
    { role: "assistant", content: null, toolCalls: [{ id: "1", name: "write_file", arguments: JSON.stringify({ path: "a", content: `x\n${PEM("")}` }) }] },
    { role: "tool", toolCallId: "1", content: `read ${SECRET}` },
  ];

  it("has no secret in any message or tool call, and a local model gets it all", async () => {
    const { guard, job, providerOf } = await guarded();
    const sent: TurnRequest[] = [];
    const turn = guard.turnFn(async (req) => (sent.push(req), { content: "ok", toolCalls: [] }), job);
    for (const id of ["cloud", "private"]) {
      await turn({ provider: providerOf(id), model: "m", messages: history });
      const text = JSON.stringify(sent.at(-1)!.messages);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain("PRIVATE KEY");
      const call = sent.at(-1)!.messages[2] as { toolCalls: { arguments: string }[] };
      expect(JSON.parse(call.toolCalls[0]!.arguments)).toEqual({ path: "a", content: `x\n${HIDDEN_SECRET}` });
    }
    await turn({ provider: providerOf("home"), model: "m", messages: history });
    expect(sent.at(-1)!.messages).toEqual(history);
    expect(JSON.stringify(history)).toContain(SECRET);
  });

  it("is masked for plain chat calls too, also when the owner said yes to that model for a local-only job", async () => {
    const { guard, job, providerOf } = await guarded();
    const sent: string[] = [];
    const chat: ChatFn = async (req) => (sent.push(JSON.stringify(req.messages)), "ok");
    await guard.chatFn(chat, { ...job, data: "local-only", cloudModel: consentTo({ id: "cloud/m", provider: "cloud", data: "allow" }, "task") })({ provider: providerOf("cloud"), model: "m", messages: [{ role: "user", content: SECRET }] });
    expect(sent[0]).toBe(JSON.stringify([{ role: "user", content: HIDDEN_SECRET }]));
  });

  it("cannot come back as a file with the secret overwritten", async () => {
    const { guard, job, providerOf } = await guarded();
    const root = mkdtempSync(join(tmpdir(), "annex-mask-"));
    const before = `TOKEN=${SECRET}\nPORT=1\n`;
    writeFileSync(join(root, ".settings"), before);
    const steps: { name: string; args: unknown }[] = [
      { name: "read_file", args: { path: ".settings" } },
      { name: "write_file", args: { path: ".settings", content: `TOKEN=${HIDDEN_SECRET}\nPORT=2\n` } },
      { name: "edit_file", args: { path: ".settings", old_text: "PORT=1", new_text: "PORT=2" } },
    ];
    const seen: string[] = [];
    const turn: TurnFn = async (req) => {
      seen.push(JSON.stringify(req.messages));
      const step = steps.shift();
      return step ? { content: "", toolCalls: [{ id: String(steps.length), name: step.name, arguments: JSON.stringify(step.args) }] } : { content: "done", toolCalls: [] };
    };
    const outputs: boolean[] = [];
    await runAgent({ provider: providerOf("cloud"), model: "m", turn: guard.turnFn(turn, job), task: "set the port to 2", root, onStep: (s) => outputs.push(s.ok) });
    expect(outputs.slice(0, 3)).toEqual([true, false, true]);
    expect(readFileSync(join(root, ".settings"), "utf8")).toBe(before.replace("PORT=1", "PORT=2"));
    expect(seen.join()).not.toContain(SECRET);
    expect(seen[2]).toContain("edit_file on the lines around it");
  });
});
