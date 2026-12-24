import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { helperFolders, helperProgram, HELPER_LANGUAGE } from "./helpers.js";
import { commandsNeedShield, refuseHiddenFoldersIn, shield } from "./jail.js";

export type RuntimeName = "docker" | "podman";

export type RuntimeChoice = "auto" | RuntimeName;

export const RUNTIME_CHOICES: RuntimeChoice[] = ["auto", "docker", "podman"];

export interface ContainerSettings {
  enabled: boolean;
  repos: string[];
  runtime: RuntimeChoice;
  image: string;
  network: boolean;
  cpus: number;
  memory: string;
}

export const DEFAULT_CONTAINER: ContainerSettings = {
  enabled: false,
  repos: [],
  runtime: "auto",
  image: "node:22-bookworm-slim",
  network: false,
  cpus: 2,
  memory: "2g",
};

export const CONTAINER_LIMITS = { cpus: { min: 0.1, max: 64 } };

export const MEMORY_SIZE = /^\d+(\.\d+)?[kmg]?$/i;

export const IMAGE_NAME = /^[a-z0-9][a-z0-9._\-/:@]*$/i;

export interface ContainerRuntime {
  name: RuntimeName;
  command: string;
  prefix: string[];
}

export interface JobContainer {
  runtime: ContainerRuntime;
  settings: ContainerSettings;
  taskId: string;
  instance?: string;
}

export type Probe = (command: string, args: string[]) => Promise<boolean>;

export type RuntimeDetector = (choice: RuntimeChoice) => Promise<ContainerRuntime | null>;

const PROBE_TIMEOUT_MS = 10_000;
const REMOVE_TIMEOUT_MS = 30_000;
const PIDS_LIMIT = "512";
const WORK_DIR = "/work";
const WORK_GIT = `${WORK_DIR}/.git`;
const TASK_LABEL = "annex.task";
const INSTANCE_LABEL = "annex.instance";
const INSTANCE_FILE = "instance-id";
const INSTANCE_ID = /^[0-9a-f]{32}$/;
const INSTANCE_ID_BYTES = 16;

export const NO_CONTAINER_GIT = "git runs outside the job's container, so a job nobody is watching may not run it where there is no sandbox. Nothing was run.";

export const NO_RUNTIME_NOTICE =
  "No Docker or Podman was found, so this job's commands run in its worktree only, as the service's user, with the network the service has.";

export interface RuntimeStart {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  done(): void;
}

const CONNECTION_SETTINGS = ["DOCKER_HOST", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH", "CONTAINER_HOST", "XDG_RUNTIME_DIR"];
const DEFAULT_SOCKET = "/var/run/docker.sock";
const UNIX_ADDRESS = /^unix:\/\/(\/.+)$/;

export function startRuntime(command: string, args: string[], env: NodeJS.ProcessEnv = process.env, added: Record<string, string> = {}): RuntimeStart {
  if (!commandsNeedShield()) return { file: command, args, env: { ...env, ...added }, done: () => undefined };
  const program = isAbsolute(command) ? command : helperProgram(command);
  const settings = Object.fromEntries(CONNECTION_SETTINGS.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
  const clean = { PATH: helperFolders().join(delimiter), LANG: HELPER_LANGUAGE, ...settings, ...added };
  const noSettings = realpathSync(mkdtempSync(join(tmpdir(), "annex-runtime-")));
  const removeSettings = (): void => rmSync(noSettings, { recursive: true, force: true });
  if (command === "podman") return { file: program, args, env: { ...clean, HOME: homedir(), XDG_CONFIG_HOME: noSettings }, done: removeSettings };
  const socket = UNIX_ADDRESS.exec(process.env.DOCKER_HOST ?? "")?.[1] ?? DEFAULT_SOCKET;
  const started = shield(program, args, null, { isHelper: true, visible: [socket, noSettings, ...(process.env.DOCKER_CERT_PATH ? [process.env.DOCKER_CERT_PATH] : [])].filter(existsSync).map((path) => realpathSync(path)) });
  return {
    ...started,
    env: { ...clean, ...started.env, DOCKER_CONFIG: noSettings },
    done: () => {
      started.done();
      removeSettings();
    },
  };
}

async function finishRuntime(command: string, args: string[], timeout: number): Promise<string | null> {
  const start = startRuntime(command, args);
  return new Promise<string | null>((resolve) => {
    execFile(start.file, start.args, { timeout, windowsHide: true, env: start.env }, (error, stdout) => resolve(error ? null : stdout));
  }).finally(start.done);
}

const probeCommand: Probe = (command, args) =>
  finishRuntime(command, args, PROBE_TIMEOUT_MS).then((answer) => answer !== null, () => false);

export async function detectRuntime(choice: RuntimeChoice, probe: Probe = probeCommand): Promise<ContainerRuntime | null> {
  const candidates: RuntimeName[] = choice === "auto" ? ["docker", "podman"] : [choice];
  for (const name of candidates) {
    if (await probe(name, ["version"])) return { name, command: name, prefix: [] };
  }
  return null;
}

export const containerName = (taskId: string) => `annex-${taskId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12) || "job"}-${randomBytes(4).toString("hex")}`;

function userArgs(runtime: ContainerRuntime): string[] {
  if (runtime.name === "podman") return ["--userns=keep-id"];
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  return uid === undefined || gid === undefined ? [] : ["--user", `${uid}:${gid}`];
}

function gitMount(root: string): string[] {
  const git = join(root, ".git");
  return existsSync(git) ? ["--mount", `type=bind,source=${git},target=${WORK_GIT},readonly`] : [];
}

export interface ContainerExtras {
  envNames: string[];
  socketFolder?: string;
  isReadOnly?: boolean;
  hasNetwork?: boolean;
  program?: string;
}

export const CONTAINER_PROGRAM = "/annex-program";
export const CONTAINER_SOCKET_FOLDER = "/annex-socket";

export function runArgs(job: JobContainer, root: string, name: string, words: string[], keepStdinOpen = false, extras: ContainerExtras = { envNames: [] }): string[] {
  if ([root, extras.socketFolder ?? "", extras.program ?? ""].some((path) => path.includes(","))) throw new Error("The job's folder has a comma in its path, which a container mount cannot take.");
  refuseHiddenFoldersIn(root);
  const { settings } = job;
  return [
    ...job.runtime.prefix,
    "run",
    "--rm",
    ...(keepStdinOpen ? ["-i"] : []),
    "--name",
    name,
    "--label",
    `${TASK_LABEL}=${job.taskId}`,
    ...(job.instance ? ["--label", `${INSTANCE_LABEL}=${job.instance}`] : []),
    ...(settings.network && extras.hasNetwork !== false ? [] : ["--network", "none"]),
    "--cpus",
    String(settings.cpus),
    "--memory",
    settings.memory,
    "--pids-limit",
    PIDS_LIMIT,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--read-only",
    "--tmpfs",
    "/tmp",
    "--mount",
    `type=bind,source=${root},target=${WORK_DIR}${extras.isReadOnly ? ",readonly" : ""}`,
    ...gitMount(root),
    ...(extras.socketFolder === undefined ? [] : ["--mount", `type=bind,source=${extras.socketFolder},target=${CONTAINER_SOCKET_FOLDER},readonly`]),
    ...(extras.program === undefined ? [] : ["--mount", `type=bind,source=${extras.program},target=${CONTAINER_PROGRAM},readonly`]),
    "-w",
    WORK_DIR,
    "-e",
    "CI=1",
    "-e",
    "HOME=/tmp",
    ...extras.envNames.flatMap((name) => ["-e", name]),
    ...userArgs(job.runtime),
    settings.image,
    ...words,
  ];
}

async function runtimeCall(runtime: ContainerRuntime, args: string[]): Promise<string> {
  return (await finishRuntime(runtime.command, [...runtime.prefix, ...args], REMOVE_TIMEOUT_MS)) ?? "";
}

export async function removeContainer(runtime: ContainerRuntime, name: string): Promise<void> {
  await runtimeCall(runtime, ["rm", "-f", name]);
}

async function removeLabelled(runtime: ContainerRuntime, filter: string): Promise<string[]> {
  const listed = await runtimeCall(runtime, ["ps", "-aq", "--filter", filter]);
  const ids = listed.split(/\s+/).filter(Boolean);
  for (const id of ids) await removeContainer(runtime, id);
  return ids;
}

export function removeTaskContainers(runtime: ContainerRuntime, taskId: string): Promise<string[]> {
  return removeLabelled(runtime, `label=${TASK_LABEL}=${taskId}`);
}

export function loadInstanceId(dataDir: string): string {
  const file = join(dataDir, INSTANCE_FILE);
  const kept = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  if (INSTANCE_ID.test(kept)) return kept;
  const made = randomBytes(INSTANCE_ID_BYTES).toString("hex");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, `${made}\n`, { mode: 0o600 });
  return made;
}

const containersConfigured = (settings: ContainerSettings): boolean => settings.enabled || settings.repos.length > 0;

export async function removeLeftoverContainers(settings: ContainerSettings, instance: string, detect: RuntimeDetector = detectRuntime): Promise<string[]> {
  if (!containersConfigured(settings)) return [];
  const runtime = await detect(settings.runtime);
  return runtime ? removeLabelled(runtime, `label=${INSTANCE_LABEL}=${instance}`) : [];
}

export function wantsContainer(settings: ContainerSettings, repo: { name: string; path: string }, asked: boolean | undefined): boolean {
  return asked === true || settings.enabled || settings.repos.includes(repo.name) || settings.repos.includes(repo.path);
}
