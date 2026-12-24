import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { homeBeyondBuilds } from "../src/home-view.js";
import { jailAvailable } from "../src/jail.js";
import { SecretStore } from "../src/secret-store.js";
import { DEFAULT_COMMAND_POLICY, runProgram } from "../src/tools.js";

const system = vi.hoisted(() => ({ hasOverlays: true }));
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const spawnSync = (file: string, args: string[], options: object) => (!system.hasOverlays && args.includes("--overlay") ? { status: 1 } : real.spawnSync(file, args, options));
  return { ...real, spawnSync };
});

const base = realpathSync(mkdtempSync(join(tmpdir(), "annex-homeview-")));
const home = join(base, "home");
const project = join(home, "projects", "app");
const PATH = process.env.PATH!;
const HAS_PRIVATE_COPIES = process.platform === "linux";
const store = new SecretStore(join(base, "data"), () => true);
const put = (path: string, text: string, mode = 0o644): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
};
const run = async (command: string, jail = false): Promise<string> => (await runProgram(["sh", "-c", command], { root: project, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000, jail })).output;

const SIGN_INS = [
  ".annex/providers.json", ".aws/credentials", ".azure/msal_token_cache.json", ".bundle/config", ".cabal/config", ".cache/google-chrome/Default/Cookies", ".cache/huggingface/token", ".cache/some-app/session", ".cargo/config.toml", ".cargo/credentials",
  ".cargo/credentials.toml", ".claude/.credentials.json", ".claude.json", ".codex/auth.json", ".conda/aau_token", ".config/annex/token", ".config/arty-cli/auth.json", ".config/chromium/Default/Cookies", ".config/claude/auth.json", ".config/gcloud/credentials.db",
  ".config/gh/hosts.yml", ".config/git/credentials", ".config/pip/pip.conf", ".config/uv/uv.toml", ".docker/config.json", ".gem/credentials", ".git-credentials", ".gnupg/key", ".gradle/gradle.properties", ".gradle/init.d/sign-in.gradle", ".kube/config",
  ".local/share/fish/fish_history", ".local/share/keyrings/login.keyring", ".local/share/opencode/auth.json", ".local/share/uv/credentials/credentials.toml", ".local/state/gh/device-id", ".m2/settings-security.xml", ".m2/settings.xml", ".mozilla/firefox/logins.json",
  ".netrc", ".npm/_logs/sign-in.log", ".npmrc", ".nuget/NuGet/NuGet.Config", ".password-store/shop.gpg", ".pypirc", ".python_history", ".ssh/id_ed25519", ".stack/config.yaml", ".stack/upload/credentials.json", ".zhistory", ".tool-of-next-year/token",
  "snap/chromium/common/Cookies", "snap/firefox/common/logins.json", "snap/tool-of-next-year/token",
  ".asdf/installs/rust/1.80/credentials.toml", ".cache/deno/location_data/x/local_storage", ".cache/ms-playwright/mcp-chrome-profile/Default/Cookies", ".conda/envs/shop/.condarc", ".dotnet/corefx/cryptography/x509stores/my/shop.pfx",
  ".fnm/node-versions/v22/installation/etc/npmrc", ".local/share/pipx/venvs/shop/pip.conf", ".nvm/versions/node/v22/etc/npmrc", ".opam/plugins/opam-publish/shop.token", ".virtualenvs/shop/pip.conf",
];

interface Build {
  tools: Record<string, string>;
  files: Record<string, string>;
  build: string;
  said: string;
}

const BUILDS: Record<string, Build> = {
  "Node, with nvm and npm's cache": {
    tools: { ".nvm/versions/node/v22/bin/fake-npm": '. "$HOME/.nvm/versions/node/v22/lib/npm.sh"; cat "$HOME/.npm/_cacache/index"; echo new >> "$HOME/.npm/_cacache/index" && mkdir -p "$HOME/.npm/_logs" && echo l > "$HOME/.npm/_logs/l" && echo built > dist.js' },
    files: { ".nvm/versions/node/v22/lib/npm.sh": "echo npm", ".npm/_cacache/index": "left-pad\n" },
    build: "fake-npm",
    said: "npm\nleft-pad",
  },
  "Node, with nvm in the settings folder and pnpm": {
    tools: { ".config/nvm/versions/node/v22/bin/fake-pnpm": '. "$(dirname "$0")/../lib/pnpm.sh"; cat "$HOME/.local/share/pnpm/store/v3/pkg"; echo x > "$HOME/.local/share/pnpm/store/v3/new" && echo stored' },
    files: { ".config/nvm/versions/node/v22/lib/pnpm.sh": "echo pnpm", ".local/share/pnpm/store/v3/pkg": "lodash\n" },
    build: "fake-pnpm",
    said: "pnpm\nlodash\nstored",
  },
  "Python, with uv, a managed Python and pip's cache": {
    tools: { ".local/bin/fake-uv": '. "$HOME/.local/share/uv/python/cpython-3.13/lib/start.sh"; cat "$HOME/.local/share/uv/tools/ruff/pyvenv.cfg" "$HOME/.cache/uv/wheel" "$HOME/.cache/pip/http/wheel"; echo x > "$HOME/.cache/uv/new" && mkdir -p .venv && echo ok' },
    files: { ".local/share/uv/python/cpython-3.13/lib/start.sh": "echo python", ".local/share/uv/tools/ruff/pyvenv.cfg": "ruff\n", ".cache/uv/wheel": "numpy\n", ".cache/pip/http/wheel": "scipy\n" },
    build: "fake-uv",
    said: "python\nruff\nnumpy\nscipy\nok",
  },
  "Rust, with rustup and cargo's registry": {
    tools: { ".cargo/bin/fake-cargo": '. "$HOME/.cargo/env"; . "$HOME/.rustup/toolchains/stable/bin/rustc.sh"; cat "$HOME/.cargo/registry/cache/serde"; echo x > "$HOME/.cargo/registry/cache/new" && : > "$HOME/.cargo/.package-cache" && mkdir -p target && echo ok' },
    files: { ".cargo/env": "echo env", ".rustup/toolchains/stable/bin/rustc.sh": "echo rustc", ".cargo/registry/cache/serde": "serde\n" },
    build: "fake-cargo",
    said: "env\nrustc\nserde\nok",
  },
  "Go, with its modules and build cache": {
    tools: { "go/bin/fake-go": 'cat "$HOME/go/pkg/mod/cache/download/m" "$HOME/go/pkg/sumdb/sum.golang.org/latest" "$HOME/.cache/go-build/00"; echo x > "$HOME/go/pkg/mod/new" && echo x > "$HOME/go/pkg/sumdb/sum.golang.org/latest" && echo x > "$HOME/.cache/go-build/01" && echo ok > app' },
    files: { "go/pkg/mod/cache/download/m": "module\n", "go/pkg/sumdb/sum.golang.org/latest": "sum\n", ".cache/go-build/00": "object\n" },
    build: "fake-go",
    said: "module\nsum\nobject",
  },
  ".NET, with its packages, and a browser to test with": {
    tools: { ".dotnet/dotnet": 'cat "$HOME/.dotnet/sdk/8.0/sdk.txt" "$HOME/.dotnet/shared/runtime.txt" "$HOME/.nuget/packages/json/lib" "$HOME/.cache/ms-playwright/chromium-1200/chrome"; echo x > "$HOME/.nuget/packages/new" && echo x > "$HOME/.cache/ms-playwright/chromium-1200/new" && echo ok' },
    files: { ".dotnet/sdk/8.0/sdk.txt": "sdk\n", ".dotnet/shared/runtime.txt": "runtime\n", ".nuget/packages/json/lib": "json\n", ".cache/ms-playwright/chromium-1200/chrome": "browser\n" },
    build: "dotnet",
    said: "sdk\nruntime\njson\nbrowser\nok",
  },
  "Haskell, with ghcup and Cabal": {
    tools: { ".ghcup/bin/fake-cabal": '. "$HOME/.ghcup/ghc/9.6/lib/ghc.sh"; cat "$HOME/.cabal/packages/hackage/index" "$HOME/.cabal/store/ghc-9.6/text"; [ -s "$HOME/.cabal/config" ] || echo default > "$HOME/.cabal/config"; echo x > "$HOME/.cabal/store/ghc-9.6/new" && echo ok' },
    files: { ".ghcup/ghc/9.6/lib/ghc.sh": "echo ghc", ".cabal/packages/hackage/index": "index\n", ".cabal/store/ghc-9.6/text": "text\n" },
    build: "fake-cabal",
    said: "ghc\nindex\ntext\nok",
  },
  "Haskell, with Stack": {
    tools: { ".local/bin/fake-stack": '. "$HOME/.stack/programs/ghc/ghc.sh"; cat "$HOME/.stack/snapshots/lts/aeson" "$HOME/.stack/pantry/hackage"; [ -s "$HOME/.stack/config.yaml" ] || echo "{}" > "$HOME/.stack/config.yaml"; echo x > "$HOME/.stack/stack.sqlite3" && echo x > "$HOME/.stack/snapshots/lts/new" && echo ok' },
    files: { ".stack/programs/ghc/ghc.sh": "echo ghc", ".stack/snapshots/lts/aeson": "aeson\n", ".stack/pantry/hackage": "pantry\n" },
    build: "fake-stack",
    said: "ghc\naeson\npantry\nok",
  },
  "Haskell, with Cabal in the newer folders": {
    tools: { ".ghcup/bin/fake-cabal-new": '[ -s "$HOME/.config/cabal/config" ] || echo default > "$HOME/.config/cabal/config"; cat "$HOME/.local/state/cabal/store/text" "$HOME/.cache/cabal/packages/index"; echo x > "$HOME/.local/state/cabal/store/new" && echo ok' },
    files: { ".config/cabal/config": "password: hers\n", ".local/state/cabal/store/text": "text\n", ".cache/cabal/packages/index": "index\n" },
    build: "fake-cabal-new",
    said: "text\nindex\nok",
  },
};

beforeAll(() => {
  mkdirSync(project, { recursive: true });
  for (const name of SIGN_INS) put(join(home, name), "sign-in-5521", 0o600);
  for (const { tools, files } of Object.values(BUILDS)) {
    for (const [name, script] of Object.entries(tools)) put(join(home, name), `#!/bin/sh\n${script}\n`, 0o755);
    for (const [name, text] of Object.entries(files)) put(join(home, name), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: project });
});
beforeEach(() => {
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const folders = Object.values(BUILDS).flatMap(({ tools }) => Object.keys(tools).map((name) => dirname(join(home, name))));
  vi.stubEnv("PATH", [...new Set(folders), PATH].join(delimiter));
  store.set("shop-api", { value: "tok_4Zt9QmX27vLpRb81", hosts: ["api.example.com"] });
});
afterEach(() => {
  vi.unstubAllEnvs();
  system.hasOverlays = true;
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe.runIf(jailAvailable())("the home folder while a secret is stored", () => {
  const look = (paths: string[]): string => `cat ${paths.map((path) => `'${path}'`).join(" ")} 2>/dev/null | grep -c sign-in; echo end`;

  it.each([false, true])("shows none of the sign-ins (unattended: %s)", async (jail) => {
    const command = `${SIGN_INS.map((name) => `grep -qs sign-in '${join(home, name)}' && echo '${name}'`).join("; ")}; echo end`;
    expect(await run(command, jail)).toBe("end");
  });

  it.runIf(process.platform === "linux")("shows none that is made while a command runs", async () => {
    const running = run(`echo ready > started; while [ ! -e go-on ]; do sleep 0.05; done; ${look([join(home, ".new-tool", "token"), join(home, ".cargo", "new-token")])}`);
    await vi.waitUntil(() => existsSync(join(project, "started")));
    put(join(home, ".new-tool", "token"), "sign-in-5521");
    put(join(home, ".cargo", "new-token"), "sign-in-5521");
    writeFileSync(join(project, "go-on"), "");
    expect(await running).toBe("0\nend");
  });

  it.each([
    ["XDG_CONFIG_HOME", "settings", ["gh/hosts.yml", "gcloud/credentials.db", "uv/uv.toml", "tool-of-next-year/token"]],
    ["XDG_DATA_HOME", "share", ["uv/credentials/credentials.toml", "keyrings/login.keyring", "virtualenvs/shop/pip.conf"]],
    ["CARGO_HOME", "cargo", ["credentials.toml"]],
    ["STACK_ROOT", "stack", ["config.yaml", "upload/credentials.json"]],
    ["CABAL_DIR", "cabal", ["config"]],
    ["GH_CONFIG_DIR", "gh", ["hosts.yml"]],
    ["CLOUDSDK_CONFIG", "gcloud", ["credentials.db"]],
  ])("shows none where %s was moved, inside the home folder or outside it", async (setting, name, files) => {
    for (const moved of [join(home, `my-${name}`), join(base, `moved-${name}`)]) {
      for (const file of files) put(join(moved, file), "sign-in-5521");
      vi.stubEnv(setting, moved);
      for (const jail of [false, true]) expect(await run(look(files.map((file) => join(moved, file))), jail), `${moved} ${jail}`).toBe("0\nend");
    }
  }, 20_000);

  it("hides gh and gcloud when the settings folder is the home folder itself", async () => {
    vi.stubEnv("XDG_CONFIG_HOME", home);
    for (const name of ["gh/hosts.yml", "gcloud/credentials.db"]) put(join(home, name), "sign-in-5521");
    expect(await run(look([join(home, "gh/hosts.yml"), join(home, "gcloud/credentials.db")]))).toBe("0\nend");
  });

  it("follows links: a sign-in kept in a folder without a dot stays hidden, and a tool's folder kept elsewhere works", async () => {
    put(join(home, "dotfiles", "ssh", "id_shop"), "sign-in-5521");
    symlinkSync(join(home, "dotfiles", "ssh"), join(home, ".aws-link"));
    put(join(home, "big", "rbenv", "version"), "3.3\n");
    symlinkSync(join(home, "big", "rbenv"), join(home, ".rbenv"));
    symlinkSync(join(home, ".ssh"), join(home, "keys"));
    put(join(home, "big", "pyenv", "versions", "3.12", "pip.conf"), "sign-in-5521");
    symlinkSync(join(home, "big", "pyenv"), join(home, ".pyenv"));
    expect(await run(look([join(home, ".pyenv/versions/3.12/pip.conf"), join(home, "big/pyenv/versions/3.12/pip.conf")]))).toBe("0\nend");
    put(join(home, "big", "volta", "image", "node", "v22", "etc", "npmrc"), "sign-in-5521");
    mkdirSync(join(home, ".volta"), { recursive: true });
    symlinkSync(join(home, "big", "volta"), join(home, ".volta", "tools"));
    expect(await run(look([join(home, ".volta/tools/image/node/v22/etc/npmrc"), join(home, "big/volta/image/node/v22/etc/npmrc")]))).toBe("0\nend");
    expect(await run(`${look([join(home, "dotfiles/ssh/id_shop"), join(home, ".aws-link/id_shop"), join(home, "keys/id_ed25519")])}; cat ${home}/.rbenv/version`)).toBe("0\nend\n3.3");
  });

  it.each(Object.entries(BUILDS))("builds as before: %s", async (_name, { build, said }) => {
    const command = `${build} 2>&1; echo "exit $?"`;
    const files = Object.values(BUILDS).flatMap((each) => Object.keys(each.files)).map((name) => join(home, name));
    const content = (): string[] => files.map((file) => readFileSync(file, "utf8"));
    const before = content();
    const shielded = await run(command);
    if (HAS_PRIVATE_COPIES) expect(shielded).toBe(`${said}\nexit 0`);
    else expect(shielded).toContain("Operation not permitted");
    expect(content()).toEqual(before);
    store.remove("shop-api");
    const saved = files.map((file, i) => [file, before[i]!] as const);
    expect(await run(command)).toBe(`${said}\nexit 0`);
    for (const [file, text] of saved) writeFileSync(file, text);
  });

  const FIRST_RUNS: [tool: string, folder: string, marker: string, settings: string][] = [
    ["dotnet", ".dotnet", "9.0.100.dotnetFirstUseSentinel", ""],
    ["dotnet's machine id", ".dotnet", "MachineId.v1.dotnetUserLevelCache", ""],
    ["NuGet's settings", ".nuget", "NuGet/NuGet.Config", ""],
    ["NuGet's migrations", ".local/share/NuGet", "Migrations/1", ""],
    ["npm", ".npm", "_update-notifier-last-checked", "npm_config_cache"],
    ["pip", ".cache", "pip/selfcheck/one.json", "XDG_CACHE_HOME"],
    ["cargo", ".cargo", ".package-cache", "CARGO_HOME"],
    ["Deno", ".cache", "deno/dep_analysis_cache_v2", "XDG_CACHE_HOME"],
    ["conda", ".conda", "environments.txt", ""],
    ["Maven", ".m2", "repository/one", ""],
    ["Bundler", ".bundle", "cache/one", ""],
    ["gh's settings", ".config/gh", "config.yml", ""],
    ["gh's state", ".local/state/gh", "state.yml", ""],
  ];

  it.runIf(process.platform === "linux").each(FIRST_RUNS)("lets %s make its file at the first run, with its folder there or not", async (_tool, folder, marker, setting) => {
    for (const isThere of [true, false]) {
      const newHome = mkdtempSync(join(base, "new-"));
      const root = join(newHome, "app");
      mkdirSync(root);
      if (isThere) mkdirSync(join(newHome, folder), { recursive: true });
      vi.stubEnv("HOME", newHome);
      if (setting) vi.stubEnv(setting, undefined);
      const place = setting ? `\${${setting}:-$HOME/${folder}}` : `$HOME/${folder}`;
      const command = `f="${place}/${marker}"; [ -e "$f" ] || { mkdir -p "$(dirname "$f")" && echo first > "$f"; } && cat "$f"`;
      const { output } = await runProgram(["sh", "-c", command], { root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000 });
      expect(output, `folder there: ${isThere}`).toBe("first");
      expect(existsSync(join(newHome, folder, marker))).toBe(false);
    }
  });

  it.runIf(process.platform === "linux").each(FIRST_RUNS.filter(([, , marker]) => !/^(repository|cache)\//.test(marker)))("lets %s make its file on a system that cannot make private copies", async (_tool, folder, marker, setting) => {
    system.hasOverlays = false;
    const newHome = mkdtempSync(join(base, "new-"));
    const root = join(newHome, "app");
    mkdirSync(root);
    put(join(newHome, ".nuget", "packages", "json"), "json");
    vi.stubEnv("HOME", newHome);
    if (setting) vi.stubEnv(setting, undefined);
    const place = setting ? `\${${setting}:-$HOME/${folder}}` : `$HOME/${folder}`;
    const { output } = await runProgram(["sh", "-c", `f="${place}/${marker}"; mkdir -p "$(dirname "$f")" && echo first > "$f" && cat "$f"; echo x > "$HOME/.nuget/packages/new"`], { root, policy: DEFAULT_COMMAND_POLICY, commandTimeoutMs: 20_000 });
    expect(output).toMatch(/^first\n[^]*Read-only file system/);
  });

  it("shows the marks of dotnet's first run by the shape of their names, and nothing that only looks like one", async () => {
    const seen = ["8.0.404.dotnetFirstUseSentinel", "9.0.100-rc.2.24474.11.aspNetCertificateSentinel", "8.0.404.toolpath.sentinel"];
    const unseen = ["token.dotnetFirstUseSentinel", "8.0.404.dotnetFirstUseSentinel.token", "8.0.404.token", "7.0.100.dotnetFirstUseSentinel", "6.0.100.dotnetFirstUseSentinel"];
    for (const name of [...seen, ...unseen.slice(0, 3)]) put(join(home, ".dotnet", name), "");
    symlinkSync(join(home, ".ssh", "id_ed25519"), join(home, ".dotnet", unseen[3]!));
    mkdirSync(join(home, ".dotnet", unseen[4]!));
    const names = (list: string[]): string[] => list.map((name) => join(home, ".dotnet", name));
    const shown = await run([...seen, ...unseen].map((name) => `{ [ -e '${home}/.dotnet/${name}' ] || [ -L '${home}/.dotnet/${name}' ]; } && echo '${name}'`).join("; "));
    expect(seen.filter((name) => shown.split("\n").includes(name))).toEqual(seen);
    expect(unseen.filter((name) => shown.split("\n").includes(name))).toEqual([]);
    expect(homeBeyondBuilds(home)).toEqual(expect.arrayContaining(names(unseen)));
    expect(homeBeyondBuilds(home).filter((path) => names(seen).includes(path))).toEqual([]);
  });

  it.runIf(process.platform === "linux")("shows none of the sign-ins of a tool whose folder is made for it", async () => {
    expect(await run(`echo own > ${home}/.config/gh/hosts.yml; cat ${home}/.config/gh/hosts.yml; ls -A ${home}/.config/gh ${home}/.local/state/gh ${home}/.nuget`)).toBe(`own\n${home}/.config/gh:\nhosts.yml\n\n${home}/.local/state/gh:\n\n${home}/.nuget:\npackages`);
    expect(readFileSync(join(home, ".config/gh/hosts.yml"), "utf8")).toBe("sign-in-5521");
  });

  it("shows the owner's own files to read, and no name that is not on the list", async () => {
    put(join(home, "notes.txt"), "mine");
    expect(await run(`cat ${home}/notes.txt; echo x > ${home}/notes.txt; ls -A ${home}/.cargo ${home}/.local/share/uv`)).toMatch(HAS_PRIVATE_COPIES ? /^mine[^]*bin\nenv\nregistry\n[^]*python\ntools[^]*Read-only file system/ : /^mine[^]*notes\.txt: Operation not permitted[^]*\.cargo: Operation not permitted[^]*uv: Operation not permitted/);
    expect(homeBeyondBuilds(home)).toEqual(expect.arrayContaining([join(home, ".cargo", "credentials.toml"), join(home, ".local/share/uv/credentials"), join(home, ".cache/some-app")]));
  });
});
