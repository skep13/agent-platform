import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runAgent } from "../src/agent.js";
import { normalizeConfig } from "../src/config.js";
import { Guard } from "../src/guard.js";
import { HIDDEN_SECRET, maskSecrets } from "../src/mask.js";
import { Registry } from "../src/registry.js";

const keyText = (length: number) => `MII${Array.from({ length: 40 }, (_, i) => createHash("sha512").update(String(i)).digest("base64").slice(0, 86)).join("")}`.slice(0, length);
const linesOf = (text: string, width: number) => text.match(new RegExp(`.{1,${width}}`, "g"))!;
const numbered = (mark: (i: number) => string) => (lines: string[]) => lines.map((line, i) => `${mark(i + 1)}${line}`).join("\n");
const each = (before: string, after = "") => (lines: string[]) => lines.map((line) => `${before}${line}${after}`).join("\n");

const SHAPES: Record<string, (lines: string[]) => string> = {
  "as it is": each(""),
  "with CRLF": (lines) => lines.join("\r\n"),
  "from read_file": numbered((i) => `${i}\t`),
  "from search_text": numbered((i) => `certs/my server.pem:${i}: `),
  "from grep -rn -A 40": numbered((i) => (i === 1 ? "certs/server.pem:1:" : `certs/server.pem-${i}-`)),
  "from grep -n": numbered((i) => `${i}:`),
  "from grep on Windows": numbered((i) => `C:\\new\\server.pem:${i}:`),
  "from grep in a YAML file": numbered((i) => `values.yaml-${i}-    `),
  "from the log of a container": each("web_1  | "),
  "from git blame": numbered((i) => `^a1b2c3d (Some One 2026-12-22 10:00:00 +0000 ${i}) `),
  "behind //": each("// "),
  "behind // without a space": each("//"),
  "behind #": each("# "),
  "behind * in a block": each(" * "),
  "behind --": each("-- "),
  "behind REM": each("REM "),
  "quoted in a mail": each("> "),
  "added in a diff": each("+"),
  "removed in a diff": each("-"),
  "indented": each("    "),
  "as joined strings": each('  "', '\\n" +'),
  "as a list of strings": each("  '", "',"),
  "as Python bytes": each('    b"', '\\n"'),
  "as joined strings in a comment": each('//  "', '\\n" +'),
  "in one line of JSON": (lines) => `{"key": "${lines.join("\\n")}\\n", "port": 1}`,
  "in JSON inside a string": (lines) => `{\\"key\\":\\"${lines.join("\\\\n")}\\\\n\\"}`,
  "in one line of an env file": (lines) => `KEY="${lines.join("\\n")}"`,
  "in one line with spaces": (lines) => lines.join(" "),
  "in one line with nothing between": (lines) => `${lines[0]}${lines.slice(1).join("")}`,
  "with empty lines between": (lines) => lines.join("\n\n"),
};

const HEADERS = ["Proc-Type: 4,ENCRYPTED", "DEK-Info: AES-128-CBC,AB01CD23EF45", ""];

describe("a private key", () => {
  it.each(Object.keys(SHAPES))("is hidden %s, whatever its width and with or without an end", (name) => {
    for (const width of [16, 32, 64, 76, 5000]) {
      for (const headers of [[], HEADERS]) {
        const body = linesOf(keyText(1624), width);
        const key = ["-----BEGIN RSA PRIVATE KEY-----", ...headers, ...body];
        const whole = maskSecrets(`before = 1\n${SHAPES[name]!([...key, "-----END RSA PRIVATE KEY-----"])}\nafter = 2`);
        const cut = maskSecrets(`before = 1\n${SHAPES[name]!(key)}`);
        for (const masked of [whole, cut]) {
          expect(body.filter((line) => masked.includes(line))).toEqual([]);
          expect(masked).toContain("before = 1\n");
          expect(masked).toContain(HIDDEN_SECRET);
        }
        expect(whole).toContain("\nafter = 2");
      }
    }
  });

  it("without an end hides its own lines and no more", () => {
    const start = ["-----BEGIN PRIVATE KEY-----", ...linesOf(keyText(200), 64)];
    for (const next of ["", "const port = 8080;", "server.pem-7-", "--", "}", "return key;", "The key above is an old one."]) {
      expect(maskSecrets(`${start.join("\n")}\n${next}\nPORT = 1\nend`)).toBe(`${HIDDEN_SECRET}\n${next}\nPORT = 1\nend`);
    }
    expect(maskSecrets(`${start.join("\n")}…`)).toBe(`${HIDDEN_SECRET}…`);
    const longerThanAnyKey = `${start[0]}\n${`${keyText(64)}\n`.repeat(2000)}`;
    expect(maskSecrets(longerThanAnyKey)).toContain(keyText(64));
  });

  it("hides every key of a text and what stands between them stays", () => {
    const key = ["-----BEGIN PRIVATE KEY-----", ...linesOf(keyText(200), 64)].join("\n");
    const text = `one\n${key}\ntwo is here\n${key}\n-----END PRIVATE KEY-----\nthree`;
    expect(maskSecrets(text)).toBe(`one\n${HIDDEN_SECRET}\ntwo is here\n${HIDDEN_SECRET}\nthree`);
  });
});

const pass = "hunter2x9";
const SECRETS = [
  `password: ${pass}`, `password: "${pass}"`, `password = '${pass}'`, `"password": "${pass}"`, `PASSWORD=${pass}`, `export DB_PASSWORD=${pass}`, `DB_PASSWORD="${pass}"`, `12\tDB_PASSWORD=${pass}`,
  `API_TOKEN='${pass}'`, `apiKey: "${pass}"`, `api_key = "${pass}"`, `client_secret: ${pass}`, `"access_token":"${pass}"`, `private-key: ${pass}`, `auth_key: \`${pass}\``, `passphrase: ${pass}`,
  `postgres://app:${pass}@db/main`, `https://u:${pass}@example.com/a`, "redis://:hunter2x9@cache:6379", `Authorization: Bearer ${pass}abcdefgh`, `Authorization: Basic ${pass}abcdefgh==`,
  `password: "1.2.3-${pass}"`, `password: "10.20.30.${pass}"`, `token: "v1.2.3${pass}"`, `webhook_secret: "https://hooks.example.com/T0/${pass}"`, `secret: https://hooks.example.com/T0/${pass}`, `token: "https://example.com/?k=${pass}"`,
  `password: "abc.${pass}"`, `password: 'users[${pass}]'`, `DB_PASSWORD=abc\\nightmare${pass}`, `DB_PASSWORD=correct\\n${pass}`, `{"A_TOKEN": "x", "password": "${pass}"}`,
];

const HARMLESS = [
  "const token = readToken(config2);", "password: string;", "apiKeyEnv: OPENROUTER_API_KEY", "maxTokens: 4096", 'type="password" name="password"', "TOKEN=${GITHUB_TOKEN2}", "API_KEY=$API_KEY2", "API_KEY=", "tokens = 1234567890",
  "https://example.org:8443/a@b", "sha256-a1b2c3d4e5", "token: process.env.TOKEN2", "skip-this-one-please-it-is-long", "the secret: patience and 2 cups", "[tool.black]", "commit 3f9a0c1d2e4b5a6c7d8e9f00112233445566778",
  "integrity: sha512-9Wk0yUwpTJJLyk0yJ8Hh4T3YzgLyIuYbQ1mE1rJc0VxGqA==", '"tokenHash": "9b74c9897bac770ffc029102a200c5de"', '"auth-token": "^4.0.0-rc1"', '"token": "^4.1.2"', "def connect(user=None, password=None, token=None):", "    password=password",
  "    token=token2", "client = Client(api_key=settings.api_key2, token=token1)", "        self._token = None", "PASSWORD = os.environ['DB_PASSWORD2']", "API_KEY = DEFAULT_KEY_2", "access_token = response.token2", "password: users[2]", "if (a.token === b2.token2) return;",
  "--password=PASSWORD", "--token=$TOKEN2", "--max-token=4096", "--secret=id=npmrc2", "grant_type=password", '"token": "https://oauth2.example.com/token"', "the machine learning password is 12 long", "curl -u $USER:$PASS2 https://example.com", "secret=/run/secrets/db2", "SG.md and s.length",
  'const BEGIN = "-----BEGIN PRIVATE KEY-----";', "export const isKey = (text: string) => text.startsWith(BEGIN);", '# "-----BEGIN PRIVATE KEY-----" opens a key', "run();", 'const pem = ["-----BEGIN PRIVATE KEY-----", body, "-----END PRIVATE KEY-----"].join("\\n");',
  'grep -c "BEGIN PRIVATE KEY" server.pem', "-----BEGIN CERTIFICATE-----", "-----BEGIN PUBLIC KEY-----", "ssh-keygen -t ed25519 -f key2", "git checkout a1b2c3d", 'import { readFile } from "node:fs/promises";', "for (let i = 0; i < 10; i++) total += i;", "SELECT id2 FROM users WHERE id = 7;",
  "docker run -p 8080:80 nginx:1.27", "FROM node:22-alpine3.20", "- uses: actions/checkout@v4", "color: #a1b2c3;", "uuid = 123e4567-e89b-12d3-a456-426614174000", "Bearer tokens are sent in a header", "npm install --save-dev vitest@3.2.7",
  "machine a has 2 disks", "x = y2 ? tokenA1 : tokenB2;", "func (s *Server) Token2() string {", "<input type=\"password\" id=\"pw2\">",
];

describe("the forms a secret and code can have", () => {
  it("hides every secret of the list", () => {
    expect(SECRETS.filter((text) => maskSecrets(text).includes(pass))).toEqual([]);
    expect(SECRETS.filter((text) => !maskSecrets(text).includes(HIDDEN_SECRET))).toEqual([]);
  });

  it("leaves every harmless line readable, alone and as one file", () => {
    expect(HARMLESS.length).toBeGreaterThanOrEqual(60);
    expect(HARMLESS.filter((text) => maskSecrets(text) !== text)).toEqual([]);
    expect(maskSecrets(HARMLESS.join("\n"))).toBe(HARMLESS.join("\n"));
  });
});

describe("text made to be slow", () => {
  const HEADS = ["", "token=", "password: ", 'password: "', "A_TOKEN=", "--token ", "[a]\ntoken = ", "curl -u a:", "-----BEGIN PRIVATE KEY-----\n"];
  const PIECES = ["a1", "a", "a.", "a[", "[a]", " ", "\n", "\\", "\\n", "=", "/", "1\t", "?token=aaaaaa", "token: a1", 'token="', "curl -u ", "curl\\\n", "--token=a1aaaa(", "machine a login b ", "eyJaaaaaaaaaa.", "-----BEGIN PRIVATE KEY-----", `-----BEGIN PRIVATE KEY-----\n${keyText(16)}\n`];

  function slowest(size: number, heads: string[]): { ms: number; text: string } {
    let worst = { ms: 0, text: "" };
    for (const head of heads) {
      for (const piece of PIECES) {
        for (const tail of ["", "("]) {
          const text = head + piece.repeat(Math.ceil(size / piece.length)) + tail;
          const started = performance.now();
          maskSecrets(text);
          const ms = performance.now() - started;
          if (ms > worst.ms) worst = { ms, text: JSON.stringify([head, piece, tail]) };
        }
      }
    }
    return worst;
  }

  it("takes less than a second for 100,000 and for 1,000,000 characters", () => {
    expect(slowest(100_000, HEADS)).toMatchObject({ ms: expect.toSatisfy((ms: number) => ms < 1000) });
    expect(slowest(1_000_000, ["token=", 'password: "'])).toMatchObject({ ms: expect.toSatisfy((ms: number) => ms < 1000) });
  }, 60_000);

  it("does not hold up an agent that reads six such files", async () => {
    const config = normalizeConfig({ providers: [{ id: "cloud", baseUrl: "http://cloud.test/v1" }] });
    const registry = new Registry(config, async () => ["m"]);
    await registry.refresh();
    const guard = new Guard(() => registry.list(), config, null);
    const root = mkdtempSync(join(tmpdir(), "annex-slow-"));
    writeFileSync(join(root, "a.txt"), `token=${"a1".repeat(50_000)}`);
    const left = Array.from({ length: 6 }, (_, i) => ({ id: String(i), name: "read_file", arguments: JSON.stringify({ path: "a.txt", offset: 1, limit: 100 + i }) }));
    let longest = 0;
    let asked = performance.now();
    const guarded = guard.turnFn(async () => {
      longest = Math.max(longest, performance.now() - asked);
      const call = left.shift();
      return call ? { content: "", toolCalls: [call] } : { content: "done", toolCalls: [] };
    }, { data: "allow", by: "owner", ref: "t" });
    await runAgent({ provider: config.providers[0]!, model: "m", task: "read", root, turn: (req) => ((asked = performance.now()), guarded(req)) });
    expect(left).toEqual([]);
    expect(longest).toBeLessThan(1000);
  });
});
