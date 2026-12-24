import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LIBRARY_FOLDERS, PACKAGE_FOLDERS, type ServiceHost } from "../src/install.js";
import { buildMacInstallScript } from "../src/system-service-macos.js";
import { buildWindowsInstallScript } from "../src/system-service-windows.js";
import { buildSystemInstallScript } from "../src/system-service.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const SCOPE = "@agent-platform/";
const onWindows = process.platform === "win32";
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replaceAll("\r\n", "\n");

interface Manifest {
  dependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

const manifest = (path: string) => JSON.parse(read(path)) as Manifest;
const librariesOf = (folder: string) => Object.keys(manifest(`packages/${folder}/package.json`).dependencies ?? {}).filter((name) => name.startsWith(SCOPE)).map((name) => name.slice(SCOPE.length));

function importedBy(folder: string): string[] {
  const source = readdirSync(join(ROOT, "packages", folder, "src")).filter((file) => file.endsWith(".ts")).map((file) => read(`packages/${folder}/src/${file}`)).join("\n");
  return [...new Set([...source.matchAll(/from "@agent-platform\/([\w-]+)"/g)].map((found) => found[1]!))].sort();
}

function neededBy(folder: string, seen = new Set<string>()): string[] {
  for (const name of librariesOf(folder)) {
    if (seen.has(name)) continue;
    seen.add(name);
    neededBy(name, seen);
  }
  return [...seen].sort();
}

const NEEDED = neededBy("core");
const ADAPTERS = readdirSync(join(ROOT, "packages")).filter((name) => name.startsWith("provider-")).sort();

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "annex-libraries-"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function builtRepository(): string {
  const source = join(scratch, "source");
  write(join(source, "package.json"), '{"type":"module"}');
  write(join(source, "packages/core/package.json"), read("packages/core/package.json"));
  write(join(source, "packages/core/dist/main.js"), [...NEEDED.map((name) => `import "${SCOPE}${name}";`), 'console.log("started");'].join("\n"));
  mkdirSync(join(source, "node_modules", SCOPE), { recursive: true });
  for (const name of NEEDED) {
    write(join(source, "packages", name, "package.json"), read(`packages/${name}/package.json`));
    write(join(source, "packages", name, "dist/index.js"), librariesOf(name).map((other) => `import "${SCOPE}${other}";`).join("\n"));
    if (!onWindows) symlinkSync(`../../packages/${name}`, join(source, "node_modules", SCOPE, name));
  }
  return source;
}

const startCore = (folder: string) => spawnSync(process.execPath, [join(folder, "packages/core/dist/main.js")], { encoding: "utf8" });
const host = (platform: NodeJS.Platform): ServiceHost => ({ platform, home: "/home/alice", env: { USER: "alice", USERNAME: "alice", APPDATA: "C:\\Users\\alice\\AppData\\Roaming", SystemRoot: "C:\\Windows" }, nodePath: "/usr/bin/node", corePath: join(scratch, "source/packages/core/dist/main.js"), uid: 1000, cwd: scratch, run: async () => ({ status: 0, output: "" }), sleep: async () => undefined });
const unixScripts = () => [
  buildSystemInstallScript(host("linux"), { print: true, force: false }),
  buildMacInstallScript(host("darwin"), "alice", "/srv/repo", "/srv/repo/config.yaml", { print: true, force: false }),
];

describe("the library packages the core needs", () => {
  it("are all declared by the package that imports them", () => {
    for (const folder of ["core", ...NEEDED]) expect(librariesOf(folder).sort(), folder).toEqual(importedBy(folder));
    expect(NEEDED.length).toBeGreaterThan(0);
  });

  it("are the ones annex install --system copies", () => {
    expect([...LIBRARY_FOLDERS].sort()).toEqual(NEEDED);
  });

  it("are built before the core and checked with everything else", () => {
    const { build, check } = manifest("package.json").scripts!;
    const at = (name: string) => build!.indexOf(`npm -w ${SCOPE}${name} run build`);
    for (const folder of ["core", ...NEEDED]) {
      for (const name of librariesOf(folder)) {
        expect(at(name), name).toBeGreaterThanOrEqual(0);
        expect(at(name), `${name} before ${folder}`).toBeLessThan(at(folder));
      }
    }
    for (const name of NEEDED) expect(check).toContain(`npm -w ${SCOPE}${name} run check`);
  });

  it("are in the Docker image, built", () => {
    const [, build, dependencies, image] = read("Dockerfile").split(/^FROM /m).slice(1);
    for (const name of NEEDED) {
      for (const stage of [build, dependencies]) expect(stage, name).toContain(`COPY packages/${name}/package.json packages/${name}/\n`);
      expect(build).toContain(`COPY packages/${name} packages/${name}\n`);
      expect(build).toContain(`npm -w ${SCOPE}${name} run build`);
      expect(image).toContain(`COPY packages/${name}/package.json /opt/annex/packages/${name}/package.json\n`);
      expect(image).toContain(`COPY --from=build /src/packages/${name}/dist /opt/annex/packages/${name}/dist\n`);
    }
  });

  it("are refreshed when the core moves to its own macOS account", () => {
    const loops = read("scripts/move-core-to-agent.sh").split("\n").filter((line) => /^\s*for p in packages\//.test(line));
    expect(loops).toHaveLength(2);
    for (const loop of loops) for (const name of NEEDED) expect(loop).toContain(` packages/${name}`);
  });

  it("go into node_modules on Windows, and a missing one is refused before anything is changed", () => {
    const script = buildWindowsInstallScript(host("win32"), { print: true, force: false });
    for (const name of NEEDED) {
      expect(script).toContain(`$StagedAdapter = Join-Path $StagingDir 'node_modules\\@agent-platform\\${name}'`);
      expect(script).toContain(`Copy-Tree (Join-Path $Source 'packages\\${name}\\dist') (Join-Path $StagedAdapter 'dist')`);
      const refusal = script.indexOf(`Fail "The core is not built: packages\\${name} is missing.`);
      expect(refusal).toBeGreaterThan(0);
      expect(refusal).toBeLessThan(script.indexOf("1/6"));
    }
  });
});

describe("the provider adapters the core loads when they are used", () => {
  it("are built, checked, copied by annex install --system and put in the desktop bundle", () => {
    expect(ADAPTERS).toEqual(["provider-anthropic", "provider-bedrock", "provider-foundry", "provider-google"]);
    expect([...PACKAGE_FOLDERS].sort()).toEqual([...LIBRARY_FOLDERS, ...ADAPTERS].sort());
    const { build, check } = manifest("package.json").scripts!;
    const bundled = /const providers = (\[[^\]]*\]);/.exec(read("apps/desktop/scripts/bundle-core.mjs"))![1]!;
    expect((JSON.parse(bundled) as string[]).sort()).toEqual(ADAPTERS);
    for (const name of ADAPTERS) {
      expect(build).toContain(`npm -w ${SCOPE}${name} run build`);
      expect(check).toContain(`npm -w ${SCOPE}${name} run check`);
    }
  });

  it("are in the Docker image with the clients they need", () => {
    const [, build, dependencies, image] = read("Dockerfile").split(/^FROM /m).slice(1);
    for (const name of ADAPTERS) {
      for (const stage of [build, dependencies]) expect(stage, name).toContain(`COPY packages/${name}/package.json packages/${name}/\n`);
      expect(build).toContain(`COPY packages/${name} packages/${name}\n`);
      expect(build).toContain(`npm -w ${SCOPE}${name} run build`);
      expect(dependencies).toMatch(new RegExp(`npm ci --omit=dev .*--workspace ${SCOPE}${name}(?: |$)`, "m"));
      expect(image).toContain(`COPY packages/${name}/package.json /opt/annex/packages/${name}/package.json\n`);
      expect(image).toContain(`COPY --from=build /src/packages/${name}/dist /opt/annex/packages/${name}/dist\n`);
    }
  });
});

describe.skipIf(onWindows)("a core that was copied somewhere", () => {
  it("starts after the copy steps of annex install --system, and not without them", () => {
    const source = builtRepository();
    for (const script of unixScripts()) {
      const staging = join(scratch, "staging");
      const copies = script.split("\n").filter((line) => line.includes('"$SOURCE/') && /^(if .*; then .*)?(mkdir|cp) /.test(line) && !line.includes("apps/web"));
      const lay = (lines: string[]) => {
        rmSync(staging, { recursive: true, force: true });
        mkdirSync(join(staging, "packages/core"), { recursive: true });
        execFileSync("/bin/sh", ["-euc", [`SOURCE='${source}'`, ...lines].join("\n").replaceAll(/\/(?:opt|usr\/local)\/[\w/-]*annex\.new/g, staging)]);
        return startCore(staging);
      };
      expect(lay(copies)).toMatchObject({ status: 0, stdout: "started\n" });
      for (const name of NEEDED) expect(lay(copies.filter((line) => !line.includes(`packages/${name}/`))).stderr, name).toContain("ERR_MODULE_NOT_FOUND");
    }
  });

  it("is refused by annex install --system when a library is not built", () => {
    const source = builtRepository();
    for (const script of unixScripts()) {
      const guard = script.split("\n").filter((line) => line.includes("The core is not built"));
      expect(script.indexOf(guard.at(-1)!)).toBeLessThan(script.indexOf("1/6"));
      const check = () => spawnSync("/bin/sh", ["-euc", [`SOURCE='${source}'`, ...guard].join("\n")], { encoding: "utf8" });
      expect(check().status).toBe(0);
      for (const name of NEEDED) {
        const built = join(source, "packages", name, "dist/index.js");
        rmSync(built);
        expect(check()).toMatchObject({ status: 1, stderr: expect.stringContaining(`packages/${name} is missing`) });
        writeFileSync(built, "");
      }
    }
  });

  it.skipIf(process.platform !== "linux")("starts inside the desktop app, and the bundle is refused when a library is not built", () => {
    const source = builtRepository();
    const packages: Record<string, unknown> = Object.fromEntries(NEEDED.map((name) => [`node_modules/${SCOPE}${name}`, { resolved: `packages/${name}`, link: true }]));
    write(join(source, "package-lock.json"), JSON.stringify({ packages }));
    write(join(source, "packages/core/package.json"), JSON.stringify({ type: "module", dependencies: Object.fromEntries(librariesOf("core").map((name) => [`${SCOPE}${name}`, "0.0.1"])) }));
    for (const adapter of ADAPTERS) {
      write(join(source, "packages", adapter, "package.json"), "{}");
      write(join(source, "packages", adapter, "dist/index.js"), "");
    }
    write(join(source, "apps/web/dist/index.html"), "");
    write(join(source, "skill-store/index.json"), "[]");
    const node = join(scratch, "node");
    writeFileSync(node, "#!/bin/sh\necho v22.0.0\n");
    cpSync(join(ROOT, "apps/desktop/scripts/bundle-core.mjs"), join(source, "apps/desktop/scripts/bundle-core.mjs"));
    const bundle = () => spawnSync(process.execPath, [join(source, "apps/desktop/scripts/bundle-core.mjs"), "--target", "x86_64-unknown-linux-gnu", "--node", node], { encoding: "utf8" });
    expect(bundle()).toMatchObject({ status: 0 });
    const staged = join(scratch, "app");
    cpSync(join(source, "apps/desktop/src-tauri/core"), staged, { recursive: true });
    expect(startCore(staged)).toMatchObject({ status: 0, stdout: "started\n" });
    for (const name of NEEDED) expect(existsSync(join(staged, "node_modules", SCOPE, name, "dist/index.js")), name).toBe(true);
    rmSync(join(source, "packages", NEEDED[0]!, "dist"), { recursive: true });
    expect(bundle()).toMatchObject({ status: 1, stderr: expect.stringContaining(`packages/${NEEDED[0]}/dist/index.js is missing`) });
  });
});
