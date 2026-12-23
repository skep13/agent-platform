import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";

const PACKAGES = fileURLToPath(new URL("../../", import.meta.url));
const SCOPE = "@agent-platform/";
const run = promisify(execFile);

function installBuilt(folder: string, name: string): void {
  const source = join(PACKAGES, name);
  const target = join(folder, "node_modules", SCOPE, name);
  mkdirSync(join(target, "dist"), { recursive: true });
  cpSync(join(source, "package.json"), join(target, "package.json"));
  for (const file of readdirSync(join(source, "src"))) {
    const built = ts.transpileModule(readFileSync(join(source, "src", file), "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext } });
    writeFileSync(join(target, "dist", file.replace(/\.ts$/, ".js")), built.outputText);
  }
  const { dependencies = {} } = JSON.parse(readFileSync(join(source, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
  for (const dependency of Object.keys(dependencies)) {
    if (!dependency.startsWith(SCOPE)) throw new Error(`${name} needs ${dependency}, which this helper does not install`);
    installBuilt(folder, dependency.slice(SCOPE.length));
  }
}

function firstBlock(readme: string, language: string): string {
  const block = new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\``, "m").exec(readme);
  if (!block) throw new Error(`The README has no ${language} block`);
  return block[1]!;
}

export async function runReadmeExample(name: string): Promise<{ printed: string; promised: string; installed: string[] }> {
  const readme = readFileSync(join(PACKAGES, name, "README.md"), "utf8").replaceAll("\r\n", "\n");
  const folder = mkdtempSync(join(tmpdir(), "library-example-"));
  try {
    installBuilt(folder, name);
    writeFileSync(join(folder, "example.mjs"), firstBlock(readme, "js"));
    const { stdout } = await run(process.execPath, ["example.mjs"], { cwd: folder });
    return { printed: stdout.replaceAll("\r\n", "\n"), promised: firstBlock(readme, "text"), installed: readdirSync(join(folder, "node_modules", SCOPE)).sort() };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
