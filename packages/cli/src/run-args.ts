import { UsageError } from "./errors.js";

export type RunAction = "stop" | "fix";
export type TrackerKind = "mlflow" | "wandb" | "tensorboard";

export interface RunRules {
  metric?: string;
  goal?: "min" | "max";
  stallPoints?: number;
  above?: number;
  below?: number;
}

export interface RunFlags {
  allow?: string;
  metric?: string;
  stall?: string;
  above?: string;
  below?: string;
  goal?: string;
  repo?: string;
}

export type RunCommand =
  | { name: "runList" }
  | { name: "runStart"; runName: string; command: string[]; repo?: string; rules?: RunRules; actions?: RunAction[] }
  | { name: "runTrack"; runName: string; tracker: TrackerKind; ref: string; rules?: RunRules; actions?: RunAction[] }
  | { name: "runShow"; id: string }
  | { name: "runStop"; id: string }
  | { name: "runRestart"; id: string }
  | { name: "runCompare"; ids: string[] }
  | { name: "alerts" }
  | { name: "watchers" }
  | { name: "watcherCheck"; watcher: string };

export const RUN_USAGE = `  runs                          List training runs and experiments: status and latest metrics
  run start <name> [--repo <name>] [run options] -- <program> [<arg>...]
                                Start a training run in a repository on the server (owner
                                token only). It runs as the service's account, outside the
                                sandbox, with only a basic environment (add names under
                                runs.passEnv). Metrics are read from its output: JSON
                                lines, or name=value and name: value pairs
  run track mlflow|wandb|tensorboard <ref> <name> [run options]
                                Follow a run in an experiment tracker set up under
                                trackers in config.yaml (wandb refs are entity/project/id)
  run show <id>                 A run's status, metrics, notes and the end of its log
  run stop <id>                 Stop a run Annex started
  run restart <id>              Start a finished run's command again, as a new run
  run compare <id> <id>...      Put runs side by side: each metric, and params that differ
  alerts                        What runs and watchers reported lately
  watchers                      The watchers set up under watchers in config.yaml (CI,
                                model servers, scheduled jobs) and what each last saw
  watcher check <name>          Check one watcher now
Run options:
  --allow stop,fix  What Annex may do when a run goes wrong, each only after you
                    answer yes on Discord, Telegram or Slack (default: alert only)
  --metric <name>   The metric --stall, --above and --below watch
  --goal min|max    Whether lower or higher is better for --stall (default min)
  --stall <n>       Alert when the metric has not improved for n points
  --above <x>       Alert when the metric rises above x
  --below <x>       Alert when the metric falls below x
  A metric that becomes NaN or infinite is always reported.`;

const TRACKERS: TrackerKind[] = ["mlflow", "wandb", "tensorboard"];
const ACTIONS: RunAction[] = ["stop", "fix"];

function number(value: string, flag: string): number {
  const parsed = Number(value);
  if (!value.trim() || !Number.isFinite(parsed)) throw new UsageError(`${flag} needs a number, got "${value}"`);
  return parsed;
}

function runRules(flags: RunFlags): RunRules | undefined {
  const rules: RunRules = {};
  if (flags.metric !== undefined) rules.metric = flags.metric;
  if (flags.goal !== undefined) {
    if (flags.goal !== "min" && flags.goal !== "max") throw new UsageError(`--goal must be min or max, got "${flags.goal}"`);
    rules.goal = flags.goal;
  }
  if (flags.stall !== undefined) {
    const points = number(flags.stall, "--stall");
    if (!Number.isInteger(points) || points < 1) throw new UsageError(`--stall needs a whole number of points of at least 1, got "${flags.stall}"`);
    rules.stallPoints = points;
  }
  if (flags.above !== undefined) rules.above = number(flags.above, "--above");
  if (flags.below !== undefined) rules.below = number(flags.below, "--below");
  if ((rules.stallPoints !== undefined || rules.above !== undefined || rules.below !== undefined) && rules.metric === undefined) throw new UsageError("--stall, --above and --below need --metric");
  return Object.keys(rules).length ? rules : undefined;
}

function runActions(allow: string | undefined): RunAction[] | undefined {
  if (allow === undefined) return undefined;
  const actions = allow.split(",").map((a) => a.trim()).filter(Boolean);
  const wrong = actions.filter((a) => !ACTIONS.includes(a as RunAction));
  if (!actions.length || wrong.length) throw new UsageError(`--allow takes ${ACTIONS.join(", ")}, separated by commas`);
  return actions as RunAction[];
}

const RUN_OPTION_FLAGS: (keyof RunFlags)[] = ["allow", "metric", "stall", "above", "below", "goal"];

export function runFlagsGiven(flags: RunFlags): string[] {
  return RUN_OPTION_FLAGS.filter((key) => flags[key] !== undefined).map((key) => `--${key}`);
}

function nonBlank(value: string | undefined, what: string): string {
  if (value === undefined || !value.trim()) throw new UsageError(`The ${what} must not be empty`);
  return value;
}

function onlyIds(rest: string[], count: number, usage: string): string[] {
  if (rest.length !== count) throw new UsageError(`Usage: annex ${usage}`);
  return rest.map((id) => nonBlank(id, "run id"));
}

export function buildRunCommand(positionals: string[], flags: RunFlags): RunCommand {
  const [sub, ...rest] = positionals;
  const optionsGiven = runFlagsGiven(flags);
  const withOptions = sub === "start" || sub === "track";
  if (optionsGiven.length && !withOptions) throw new UsageError(`${optionsGiven[0]} applies only to annex run start and annex run track`);
  if (flags.repo !== undefined && sub !== "start") throw new UsageError("--repo applies only to annex run start");
  const rules = withOptions ? runRules(flags) : undefined;
  const actions = withOptions ? runActions(flags.allow) : undefined;
  const extras = { ...(rules ? { rules } : {}), ...(actions ? { actions } : {}) };
  switch (sub) {
    case undefined:
    case "list":
      if (rest.length) throw new UsageError("annex runs takes no arguments");
      return { name: "runList" };
    case "start": {
      const [runName, ...command] = rest;
      if (!command.length) throw new UsageError("Usage: annex run start <name> [options] -- <program> [<arg>...]");
      return { name: "runStart", runName: nonBlank(runName, "run name"), command: [nonBlank(command[0], "program"), ...command.slice(1)], ...(flags.repo ? { repo: flags.repo } : {}), ...extras };
    }
    case "track": {
      const [tracker, ref, runName, ...extra] = rest;
      if (!TRACKERS.includes(tracker as TrackerKind) || extra.length || runName === undefined) throw new UsageError(`Usage: annex run track ${TRACKERS.join("|")} <ref> <name>`);
      return { name: "runTrack", tracker: tracker as TrackerKind, ref: nonBlank(ref, "tracker ref"), runName: nonBlank(runName, "run name"), ...extras };
    }
    case "show":
    case "stop":
    case "restart": {
      const [id] = onlyIds(rest, 1, `run ${sub} <id>`);
      return { name: sub === "show" ? "runShow" : sub === "stop" ? "runStop" : "runRestart", id: id! };
    }
    case "compare":
      if (rest.length < 2) throw new UsageError("Usage: annex run compare <id> <id>...");
      return { name: "runCompare", ids: rest.map((id) => nonBlank(id, "run id")) };
    default:
      throw new UsageError(`Unknown run command "${sub}". Use annex runs, run start, track, show, stop, restart or compare`);
  }
}
