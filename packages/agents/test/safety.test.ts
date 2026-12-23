import { describe, expect, it } from "vitest";
import { isPublishCommand, splitCommand } from "../src/index.js";

describe("commands that reach the network or publish", () => {
  it("are told apart from local ones", () => {
    const publish = ["git push origin main", "git fetch", "npm publish", "npm install left-pad", "npm ci", "curl https://example.com", "python3 -m pip install x", "cargo publish", "gh pr create", "npx something"];
    const local = ["git status", "git log -3", "npm test", "npm run build", "python3 -m pytest", "node make.js", "cargo test", "go test"];
    for (const c of publish) expect(isPublishCommand(splitCommand(c)), c).toBe(true);
    for (const c of local) expect(isPublishCommand(splitCommand(c)), c).toBe(false);
  });
});

describe("commands that reach the network or publish, behind a wrapper or a script name", () => {
  const publish = [
    "env curl https://x",
    "env -i FOO=1 curl https://x",
    "env -u HOME wget x",
    'env -S "curl https://x"',
    "sudo -u me npm publish",
    "nice -n 5 git push origin main",
    "nice -10 git push",
    "timeout 30 curl https://x",
    "timeout -s KILL 30s wget x",
    "nohup wget x",
    "command curl https://x",
    "exec curl https://x",
    "xargs -n 1 curl",
    "env timeout 5 nice curl x",
    "sh -c 'curl https://x'",
    'bash -lc "npm install left-pad"',
    "sh -c 'npm test && git push origin main'",
    "sh -c 'echo $(node fetch.js)'",
    "bash -c 'eval $CMD'",
    "npm run deploy",
    "npm run-script release",
    "npm run --silent publish:docs",
    "pnpm deploy",
    "pnpm run upload:assets",
    "pnpm --filter web release",
    "yarn publish:npm",
    "yarn run push-docs",
    "bun run release",
    "make publish",
    "make -C docs deploy",
    "python -m twine upload dist/x",
    "python3 -m twine check dist/x",
    "cargo publish",
    "gem push x.gem",
  ];
  const local = ["env FOO=1 node test.js", "npm run build", "npm run test", "make", "make test", "pnpm test", "yarn lint", "sh -c 'npm test'", "timeout 30 npm test", "xargs echo", "nice node make.js", "python3 -m pytest", "sh build.sh"];

  it("looks through env, xargs, sudo, nice, timeout, nohup, command, exec and sh -c to the program that runs", () => {
    for (const c of publish) expect(isPublishCommand(splitCommand(c)), c).toBe(true);
    for (const c of local) expect(isPublishCommand(splitCommand(c)), c).toBe(false);
  });

  it("finds the subcommand behind the program's own options", () => {
    const behindOptions = [
      "npm -w pkg publish",
      "npm --workspace=pkg publish",
      "npm --workspace pkg publish",
      "npm --prefix . publish",
      "npm -w x run deploy",
      "pnpm -C web publish",
      "yarn --cwd web publish",
      "cargo +nightly publish",
      "cargo --locked publish",
      "cargo -Z unstable-options publish",
      "pip --quiet install x",
      "pip3 --proxy http://p install x",
      "uv --quiet pip install x",
      "uv --directory sub pip install x",
      "go -C sub get x",
      "gem --verbose push x.gem",
      "git -C . push origin x",
      "git -c x=y push",
      "git -c credential.helper= push",
      "git --git-dir=.git push",
      "git --work-tree . push",
      "git -c alias.ship=push ship origin x",
      "git lfs push origin x",
      "python3 -mpip install x",
      "python -m uv pip install x",
      "python3 -m pip.__main__ install x",
      "mvn clean deploy",
      "gradle build publish",
    ];
    const stillLocal = ["npm -w pkg test", "npm --workspace=pkg run build", "cargo +nightly build", "cargo --locked test", "pip --quiet list", "go -C sub build", "git -C . status", "git -c core.pager=cat log", "gem --verbose list", "python3 -m pytest -q", "mvn clean test"];
    for (const c of behindOptions) expect(isPublishCommand(splitCommand(c)), c).toBe(true);
    for (const c of stillLocal) expect(isPublishCommand(splitCommand(c)), c).toBe(false);
  });
});

describe("git under another spelling of its name", () => {
  const spellings = ["git.exe", "GIT", "Git.EXE", "git.cmd", "/usr/bin/git", "C:\\Git\\cmd\\git.exe"];

  it("is classed as a push like git", () => {
    for (const git of spellings) {
      expect(isPublishCommand([git, "push"]), git).toBe(true);
      expect(isPublishCommand(["env", git, "push"]), git).toBe(true);
      expect(isPublishCommand(["sh", "-c", `${git} push`]), git).toBe(true);
      expect(isPublishCommand([git, "status"]), git).toBe(false);
    }
  });
});
