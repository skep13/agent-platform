#!/usr/bin/env node
// Makes the macOS disk image from the bundled Oriel.app: the app and a link to Applications.
// Run after `tauri bundle --bundles app`.
//
// Tauri can make one too, but it mounts the image to arrange it and then has to eject it. On
// GitHub's Intel Macs the eject times out and the build fails. `hdiutil create` with a folder
// needs no eject of ours. (`hdiutil makehybrid` mounts nothing at all, but it adds Finder
// information to the files, and the app's signature is then no longer valid.)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TRIES = 3;
const tauri = resolve(dirname(fileURLToPath(import.meta.url)), "../src-tauri");
const { productName, version } = JSON.parse(readFileSync(join(tauri, "tauri.conf.json"), "utf8"));
const bundle = join(tauri, "target/release/bundle");
const app = join(bundle, "macos", `${productName}.app`);
const image = join(bundle, "dmg", `${productName}_${version}_${process.arch === "arm64" ? "aarch64" : "x64"}.dmg`);

if (!existsSync(app)) {
  console.error(`make-dmg: ${app} is not there. Run "tauri bundle --bundles app" first.`);
  process.exit(1);
}

const run = (file, ...args) => execFileSync(file, args, { stdio: "inherit" });
const stage = mkdtempSync(join(tmpdir(), "oriel-dmg-"));
try {
  run("ditto", app, join(stage, `${productName}.app`));
  symlinkSync("/Applications", join(stage, "Applications"));
  rmSync(dirname(image), { recursive: true, force: true });
  mkdirSync(dirname(image), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try {
      run("hdiutil", "create", "-srcfolder", stage, "-volname", productName, "-fs", "HFS+", "-format", "UDZO", "-ov", image);
      break;
    } catch (e) {
      if (attempt === TRIES) throw e;
      console.error(`make-dmg: try ${attempt} of ${TRIES} failed, trying again.`);
    }
  }
  run("hdiutil", "verify", image);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
console.log(`make-dmg: ${image}`);
