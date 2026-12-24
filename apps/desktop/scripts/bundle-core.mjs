#!/usr/bin/env node
// Puts a runnable core inside the desktop app, so the app can start one on a machine that has
// nothing else installed. Run after `npm run build` at the repository root.
//
//   src-tauri/core/       the core with the same layout as the repository (packages/core/dist,
//                         apps/web/dist, skill-store) and its production node_modules, copied
//                         from the root node_modules at the versions in package-lock.json
//   src-tauri/binaries/   node-<target triple>: the Node.js runtime the core runs on
//
// Node comes from --node <path>, else ORIEL_NODE, else the node running this script. It must be
// a self-contained build (the official one from nodejs.org, or actions/setup-node); a Homebrew
// node links to Homebrew's libraries and would not start on another Mac, so it is refused.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const tauri = resolve(here, "../src-tauri");
const stage = join(tauri, "core");
const binaries = join(tauri, "binaries");

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function fail(message) {
  console.error(`bundle-core: ${message}`);
  process.exit(1);
}

const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages;
const pkgJson = (dir) => JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));

/** Where node would find `name` when required from the package at lock path `from`. */
function locate(from, name) {
  let dir = from;
  for (;;) {
    const candidate = `${dir ? `${dir}/` : ""}node_modules/${name}`;
    if (lock[candidate]) return candidate;
    if (!dir) return undefined;
    const cut = dir.lastIndexOf("/node_modules/");
    dir = cut < 0 ? "" : dir.slice(0, cut);
  }
}

/** Every package the given dependencies need at run time, as top-level lock paths. */
function closure(names) {
  const seen = new Set();
  const top = new Set();
  const visit = (from, name, optional) => {
    const at = locate(from, name);
    if (!at) {
      if (optional) return;
      fail(`${name} (needed by ${from || "the core"}) is not in package-lock.json; run npm install`);
    }
    if (seen.has(at)) return;
    seen.add(at);
    const entry = lock[at];
    if (entry.link) return; // a workspace package, copied on its own below
    if (!at.slice("node_modules/".length).includes("/node_modules/")) top.add(at);
    for (const dep of Object.keys(entry.dependencies ?? {})) visit(at, dep, false);
    for (const dep of Object.keys(entry.optionalDependencies ?? {})) visit(at, dep, true);
    for (const dep of Object.keys(entry.peerDependencies ?? {})) visit(at, dep, true);
  };
  for (const name of names) visit("", name, false);
  return [...top].sort();
}

function copy(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, dereference: true, filter: (src) => !src.endsWith(".map") });
}

const SCOPE = "@agent-platform/";
const core = pkgJson("packages/core");
const providers = ["provider-anthropic", "provider-google", "provider-bedrock", "provider-foundry"];
const libraries = Object.keys(core.dependencies ?? {}).filter((name) => name.startsWith(SCOPE)).map((name) => name.slice(SCOPE.length));

for (const built of ["packages/core/dist/main.js", ...libraries.map((name) => `packages/${name}/dist/index.js`), "apps/web/dist/index.html", ...providers.map((name) => `packages/${name}/dist/index.js`)]) {
  if (!existsSync(join(root, built))) fail(`${built} is missing; run npm run build at the repository root first`);
}

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

const runtimeDeps = [...Object.keys(core.dependencies ?? {}), ...providers.flatMap((p) => Object.keys(pkgJson(`packages/${p}`).dependencies ?? {}))];
const packages = closure([...new Set(runtimeDeps)]);
for (const at of packages) copy(join(root, at), join(stage, at));
for (const p of [...libraries, ...providers]) {
  const target = join(stage, "node_modules/@agent-platform", p);
  copy(join(root, "packages", p, "package.json"), join(target, "package.json"));
  copy(join(root, "packages", p, "dist"), join(target, "dist"));
}
copy(join(root, "packages/core/package.json"), join(stage, "packages/core/package.json"));
copy(join(root, "packages/core/dist"), join(stage, "packages/core/dist"));
copy(join(root, "apps/web/dist"), join(stage, "apps/web/dist"));
copy(join(root, "skill-store"), join(stage, "skill-store"));
writeFileSync(join(stage, "package.json"), `${JSON.stringify({ private: true, type: "module", description: "The core bundled with the desktop app; made by scripts/bundle-core.mjs" }, null, 2)}\n`);

// The Node.js runtime, named the way Tauri's externalBin wants it.
const triple = arg("--target") ?? execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(/^host: (.+)$/m)?.[1];
if (!triple) fail("could not read the Rust target triple; pass --target");
const node = arg("--node") ?? process.env.ORIEL_NODE ?? process.execPath;
const out = join(binaries, `node-${triple}${triple.includes("windows") ? ".exe" : ""}`);
mkdirSync(binaries, { recursive: true });
rmSync(out, { force: true });
if (process.platform === "darwin") {
  const links = execFileSync("otool", ["-L", node], { encoding: "utf8" }).split("\n").map((l) => l.trim()).filter((l) => l && !l.endsWith(":")).map((l) => l.split(" ")[0]);
  const foreign = links.filter((l) => !l.startsWith("/usr/lib/") && !l.startsWith("/System/"));
  if (foreign.length) fail(`${node} needs libraries other Macs do not have (${foreign.slice(0, 3).join(", ")}). Install the official Node.js from nodejs.org and pass --node /usr/local/bin/node.`);
  const arch = triple.startsWith("aarch64") ? "arm64" : triple.startsWith("x86_64") ? "x86_64" : undefined;
  const fat = execFileSync("lipo", ["-archs", node], { encoding: "utf8" }).trim().split(/\s+/);
  if (arch && fat.length > 1 && fat.includes(arch)) execFileSync("lipo", [node, "-thin", arch, "-output", out]);
  else cpSync(node, out);
} else {
  cpSync(node, out);
}
chmodSync(out, 0o755);
const version = execFileSync(out, ["--version"], { encoding: "utf8" }).trim();
const major = Number(version.replace(/^v/, "").split(".")[0]);
if (!(major >= 22)) fail(`${node} is Node ${version}; the core needs Node 22 or later`);

console.log(`bundle-core: ${packages.length} packages, core, web app and skill store in ${stage}`);
console.log(`bundle-core: Node ${version} from ${node} in ${out}`);
