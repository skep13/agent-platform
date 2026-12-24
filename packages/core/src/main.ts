import { keepUntrustedGitFoldersIn } from "./git-hardening.js";
import { protectFromJail } from "./jail.js";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { Auth } from "./auth.js";
import { banner } from "./banner.js";
import { bareHost, loadConfig, pageUrl } from "./config.js";
import { loadInstanceId, removeLeftoverContainers } from "./containers.js";
import { chat, chatTurn } from "./llm.js";
import { EvalRunner } from "./evals.js";
import { EvalStore } from "./eval-store.js";
import { Registry } from "./registry.js";
import { createAssistant } from "./assistant.js";
import { forgetTool, scheduleTools } from "./owner-tools.js";
import { Browser } from "./browser.js";
import { creatorCheck, type ScheduleCreator, type Scheduler } from "./schedules.js";
import type { Tool } from "./tools.js";
import { ChatService } from "./chat-service.js";
import { loadMcpConfig } from "./chat.js";
import { startMcp } from "./mcp.js";
import { annexTools } from "./annex-tools.js";
import { guideRoutes, guideTool } from "./guide-tool.js";
import { createApp } from "./server.js";
import { DEFAULT_MAX_REVISIONS, TaskStore, type RemoteApprover, type TaskOptions } from "./tasks.js";
import { Alerts } from "./alerts.js";
import { pushAlertChannels } from "./alert-push.js";
import { PushService } from "./push.js";
import { trackersFrom } from "./trackers.js";
import { RunStore } from "./runs.js";
import { bottleneckRoutes, runRoutes, watcherRoutes } from "./ops-routes.js";
import { AnnexNetwork } from "./annex-network.js";
import { annexRoutes } from "./annex-routes.js";
import { opsDoctorChecks } from "./ops-doctor.js";
import { isQuietAt } from "./ops-config.js";
import { findBottlenecks, type Bottleneck } from "./bottlenecks.js";
import { readBranchChecks, Watchers } from "./watchers.js";
import { GitHubApi, NO_TOKEN, readToken } from "./github.js";
import { ConnectorRegistry } from "./connectors.js";
import { ConnectorService } from "./connector-service.js";
import { SlackConnector } from "./slack.js";
import { dropDir } from "./dropbox.js";
import { adoptLegacy } from "./legacy.js";
import { holdDataFolder, StorageError } from "./storage.js";
import { watchSubscriptionSwitch } from "./subscription-switch.js";
import { Guard, unmeteredSpendLimits } from "./guard.js";
import type { DataView } from "./data-policy.js";
import { addConnected, providerRoutes } from "./provider-routes.js";
import { ProviderBook } from "./providers.js";
import { RESTART_CODE, updateRoutes, Updates, VERSION } from "./updates.js";
import type { ProjectMemory } from "./knowledge.js";
import { ProjectStore } from "./projects.js";
import { previewsFolder, PreviewStore } from "./previews.js";
import { shareRoutes } from "./share-routes.js";
import { ShareStore } from "./shares.js";

adoptLegacy();

function loadConfigOrExit(): ReturnType<typeof loadConfig> {
  try {
    return loadConfig();
  } catch (e) {
    console.error(`config error: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}

const ENDED_SHARES_CHECK_MS = 60 * 60_000;
const { config, path } = loadConfigOrExit();
console.log(path ? `config: ${path}` : "config: none found, using defaults (no providers)");

function holdDataFolderOrExit(dataDir: string): void {
  try {
    holdDataFolder(dataDir);
  } catch (e) {
    const reason = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ");
    if (e instanceof StorageError && e.kind === "unsupported") return console.warn(`warning: nothing keeps a second core off ${dataDir}: ${reason}`);
    console.error(`data error: ${reason}`);
    process.exit(1);
  }
}

type App = ReturnType<typeof createApp>;
let openApp: (app: App) => void;
const opened = new Promise<App>((done) => (openApp = done));

/** Takes the port. Requests that come before the app is ready wait for it. */
function takePortOrExit(): Promise<AddressInfo> {
  return new Promise((taken) => {
    const server = serve({ fetch: async (request, env) => (await opened).fetch(request, env), hostname: bareHost(config.server.host), port: config.server.port }, taken);
    server.once("error", (e: NodeJS.ErrnoException) => {
      const reason = e.code === "EADDRINUSE" ? "it is already in use" : e.message.replace(/\s+/g, " ");
      console.error(`port error: could not listen on ${config.server.host}:${config.server.port}: ${reason}`);
      process.exit(1);
    });
  });
}

const startedByApp = process.env.ANNEX_EXIT_WITH_PARENT === "1";
if (startedByApp && pageUrl(config.server.host, config.server.port) === null) {
  console.error(`config error: no page can be opened at server.host ${config.server.host}; set it to 127.0.0.1, or to :: for every address`);
  process.exit(1);
}

// Both come before anything stored is read: opening the tasks marks those that were running as
// failed and starts the waiting ones, which only the one core that will run may do.
holdDataFolderOrExit(config.dataDir);
const { port } = await takePortOrExit();

const providerBook = new ProviderBook();
addConnected(config.providers, providerBook);
const registry = new Registry(config);
if (registry.subscriptions.ledgerProblem) console.error(registry.subscriptions.ledgerProblem);
if (path) watchSubscriptionSwitch(path, registry.subscriptions, () => console.error("Subscription workers disabled because the config could not be reloaded"));
await registry.refresh();
const slots = registry.slots();

// Re-check providers every minute so models that come and go are noticed.
setInterval(() => void registry.refresh(), 60_000).unref();

function openAuthOrExit(dataDir: string): Auth {
  try {
    return new Auth(dataDir);
  } catch (e) {
    console.error(`auth error: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ")}`);
    process.exit(1);
  }
}

const auth = config.server.auth === "token" ? openAuthOrExit(config.dataDir) : undefined;
console.log(auth ? `auth: token (owner token in ${auth.ownerTokenPath})` : "auth: off, loopback only");

const instance = loadInstanceId(config.dataDir);
const annexHome = join(homedir(), ".annex");
const previews = new PreviewStore(previewsFolder(annexHome));
const agent = config.tasks.workspace ? { turn: chatTurn, workspace: config.tasks.workspace, repos: config.tasks.repos, sandboxDir: join(homedir(), ".annex", "sandboxes"), container: config.tasks.container, github: config.tasks.github, instance, previews } : undefined;
console.log(agent ? `coding agent: on, workspace ${agent.workspace}` : "coding agent: off (set tasks.workspace to a git repository to turn it on)");
const leftovers = agent ? await removeLeftoverContainers(config.tasks.container, instance) : [];
if (leftovers.length) console.log(`removed ${leftovers.length} job container(s) left from before the restart`);
const guard = new Guard(() => registry.list(), config, join(config.dataDir, "usage.jsonl"));
if (guard.ledger.problem) console.error(guard.ledger.problem);
function openTasksOrExit(): TaskStore {
  try {
    return new TaskStore(registry, chat, config.dataDir, DEFAULT_MAX_REVISIONS, config.tasks.split, agent, config.tasks.queue, guard, config.storage.backend, config.tasks.uploads);
  } catch (e) {
    if (!(e instanceof StorageError)) throw e;
    console.error(`storage error: ${e.message.replace(/\s+/g, " ")}`);
    process.exit(1);
  }
}
const tasks = openTasksOrExit();
function openProjectsOrExit(): ProjectStore {
  try {
    return new ProjectStore(config.dataDir, annexHome, { knownRepo: (given) => tasks.resolveRepo(given) !== null, listedRepo: (given) => tasks.resolveRepo(given), knownProvider: (name) => registry.namesProvider(name), ...(auth ? { knownToken: (name: string) => auth.listTokens().some((t) => t.name.toLowerCase() === name.toLowerCase()) } : {}) });
  } catch (e) {
    console.error(`projects error: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ")}`);
    process.exit(1);
  }
}
const projects = openProjectsOrExit();
tasks.useProjects(projects);
guard.useProjectBudgets((id) => projects.budgetOf(id));
guard.useProjectProviders((id) => projects.providersOf(id));
const evalStore = new EvalStore(config.dataDir);
evalStore.recoverInterrupted();
const evals = new EvalRunner(registry, evalStore, tasks.evalQueue(), undefined, chatTurn, guard);
for (const warning of unmeteredSpendLimits(config.providers, config.budgets, config.models)) console.warn(warning);
protectFromJail(annexHome, config.dataDir, ...(path ? [path] : []));
keepUntrustedGitFoldersIn(join(annexHome, "untrusted-git.json"));
const mcp = agent ? await startMcp(loadMcpConfig(annexHome), (l) => console.log(l)) : undefined;
const annex = new AnnexNetwork(annexHome);
const chats = agent
  ? new ChatService({
      registry,
      name: config.brand.name,
      turn: chatTurn,
      home: annexHome,
      sandboxDir: agent.sandboxDir,
      repos: () => tasks.repos(),
      resolveRepo: (given) => tasks.resolveRepo(given),
      startRun: (given) => runs.start(given),
      // Annex is other people's machines: not for local-only work, and not while the owner is away.
      extraTools: (view, unattended) => [...(mcp?.tools ?? []), ...(unattended ? [] : [guideTool(config.brand.name)]), ...(unattended || view.level === "local-only" ? [] : annexTools(annex))],
      tokenTools: () => mcp?.tokenTools ?? [],
      browser: new Browser(join(annexHome, "browser")),
      browserForTokens: config.browser.tokens,
      ownerTools: (view: DataView, project?: ProjectMemory, creator?: ScheduleCreator): Tool[] => (scheduler ? [forgetTool(project?.home ?? annexHome, project?.view ?? view), ...scheduleTools(scheduler, view, project?.id, creator, (id) => chats?.projectRepo(id))] : []),
      container: config.tasks.container,
      instance,
      guard,
      projects,
      startJob: (prompt, options) => tasks.create(prompt, options),
      previews,
    })
  : undefined;
const assistant = chats ? createAssistant(chats, annexHome) : undefined;
const scheduler: Scheduler | undefined = assistant?.scheduler;
scheduler?.useCreatorCheck(creatorCheck({ stampOf: (name) => auth?.itemStampOfName(name), granted: (name, project) => projects.granted({ kind: "named", name }, project) }));
const connectorController = new AbortController();
const connectorService: ConnectorService = new ConnectorService(tasks, chats, dropDir(), (id, channel, text) => connectors.send(id, channel, text));
const connectors: ConnectorRegistry = new ConnectorRegistry(config.connectors.slack?.enabled ? [new SlackConnector(config.connectors.slack, connectorService.receive)] : []);
connectors.start(connectorController.signal);
const remoteApprover: RemoteApprover = {
  reachable: () => connectors.reachable() || Boolean(assistant?.remote.reachable()),
  channel: () => connectors.reachable() ? connectors.channel() : assistant?.remote.channel() ?? "connectors",
  confirm: (question, signal, ownerOnly) => connectors.reachable()
    ? connectors.confirm(question, signal, ownerOnly)
    : assistant?.remote.confirm(question, signal, ownerOnly) ?? Promise.resolve({ yes: false, who: "" }),
};
tasks.setRemoteApprover(remoteApprover);
const slackChannel = config.connectors.slack?.channelId ?? null;
const quietNow = () => isQuietAt(config.quietHours, new Date());
tasks.setQuietHours(quietNow);
const push = new PushService(join(config.dataDir, "push"));
const pushSubject = () => `https://${config.server.allowedHosts[0] ?? "localhost"}`;
const alerts = new Alerts(() => [
  ...(assistant?.discord.configured ? [{ name: "discord", send: (text: string) => assistant.discord.send(text) }] : []),
  ...(assistant && !assistant.discord.configured && assistant.telegram.status().allowed.length ? [{ name: "telegram", send: (text: string) => assistant.telegram.broadcast(text) }] : []),
  ...(slackChannel && connectors.reachable() ? [{ name: "slack", send: (text: string) => connectors.send("slack", slackChannel, text) }] : []),
  ...pushAlertChannels(push, pushSubject, (name) => config.watchers.find((w) => w.name === name)?.kind),
], () => new Date(), quietNow);
alerts.startSendingHeld();
const trackerSetup = trackersFrom(config.trackers);
for (const problem of trackerSetup.problems) console.warn(problem);
function openRunsOrExit(): RunStore {
  try {
    return new RunStore({
      dataDir: config.dataDir,
      resolveRepo: (given) => tasks.resolveRepo(given),
      trackers: () => trackerSetup.trackers,
      alerts,
      approver: () => remoteApprover,
      ...(agent ? { startJob: (prompt: string, options: TaskOptions) => tasks.create(prompt, options) } : {}),
      passEnv: config.runs.passEnv,
      quiet: quietNow,
    });
  } catch (e) {
    console.error(`runs error: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ")}`);
    process.exit(1);
  }
}
const shares = new ShareStore(join(config.dataDir, "shares"));
setInterval(() => shares.removeEnded(), ENDED_SHARES_CHECK_MS).unref();
const runs = openRunsOrExit();
runs.startPolling();
function currentBottlenecks(): Bottleneck[] {
  return findBottlenecks({ queue: tasks.queueSnapshot(), models: registry.list(), awaiting: tasks.list().filter((t) => t.status === "awaiting_approval"), now: new Date() });
}
const watchers = new Watchers({
  dataDir: config.dataDir,
  settings: config.watchers,
  alerts,
  resolveRepo: (given) => tasks.resolveRepo(given),
  branchChecks: async (slug, branch) => {
    const token = await readToken(config.tasks.github);
    if (!token) throw new Error(NO_TOKEN);
    return readBranchChecks(new GitHubApi(config.tasks.github, token), slug, branch);
  },
  models: registry,
  ...(scheduler ? { scheduler } : {}),
  approver: () => remoteApprover,
  ...(agent ? { startJob: (prompt: string, options: TaskOptions) => tasks.create(prompt, options) } : {}),
  bottlenecks: () => currentBottlenecks(),
  quiet: quietNow,
});
if (watchers.loadProblem) console.warn(watchers.loadProblem);
watchers.start();
assistant?.scheduler.start();
void assistant?.telegram.start();
void assistant?.discord.start();
const updates = new Updates({
  file: join(annexHome, "updates.json"),
  busy: () => tasks.list().some((t) => t.status === "queued" || t.status === "running") || (chats?.list().some((c) => c.status !== "idle") ?? false) || runs.list().some((r) => r.status === "running"),
  restart: () => shutdown(RESTART_CODE),
});
if (!startedByApp) updates.start();
function shutdown(code = 0): void {
  updates.stop();
  evals.stopAll();
  runs.stopAll();
  watchers.stop();
  alerts.stop();
  connectorController.abort();
  connectorService.stop();
  connectors.stop();
  assistant?.scheduler.stop();
  chats?.browser?.stop();
  assistant?.telegram.stop();
  assistant?.discord.stop();
  chats?.stopAll();
  mcp?.stop();
  try {
    tasks.close();
  } catch (e) {
    console.error(`storage error: closing the task database failed: ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ")}`);
  } finally {
    process.exit(code);
  }
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => shutdown());
// The desktop app starts the core with a pipe on stdin and sets ANNEX_EXIT_WITH_PARENT: when the
// app goes away, even by a crash, the pipe closes and the core shuts down instead of lingering.
if (startedByApp) {
  process.stdin.on("end", () => shutdown());
  process.stdin.on("error", () => shutdown());
  process.stdin.resume();
}
const app = createApp(config, registry, tasks, auth, chats, assistant && { ...assistant, home: annexHome }, undefined, annexHome, path, connectors, evals, projects, {
  push,
  mounts: [guideRoutes(), updateRoutes(updates), providerRoutes({ providers: config.providers, registry, book: providerBook }), runRoutes(runs, alerts), watcherRoutes(watchers), bottleneckRoutes(currentBottlenecks), shareRoutes({ shares, tasks, ...(chats ? { chats } : {}), previews, server: config.server, privateNames: [homedir(), annexHome, config.dataDir, ...tasks.repos().map((r) => r.path)] }), annexRoutes(annex, config.tasks.workspace ? (prompt) => tasks.create(prompt, { tier: "ask", interactive: true }).id : undefined)],
  doctorChecks: () => opsDoctorChecks({ alerts, runs, watchers, trackers: trackerSetup.trackers, trackerProblems: trackerSetup.problems, quietHours: config.quietHours, bottlenecks: currentBottlenecks }),
});
openApp!(app);
console.log(banner({ name: config.brand.name, version: VERSION, url: `http://${config.server.host}:${port}`, providers: registry.providers(), slots }));
// One plain line a program that started the core (the desktop app) can wait for.
if (startedByApp) console.log(`annex-ready ${pageUrl(config.server.host, port)}`);
