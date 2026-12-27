import { dataView, type DataView } from "./data-policy.js";
import { readMemory, visibleNotes, writeMemory, type NoteList } from "./knowledge.js";
import { isAccess, ScheduleError, type Schedule, type ScheduleCreator, type Scheduler } from "./schedules.js";
import type { Tier } from "./safety.js";
import { fail, ok, type Tool } from "./tools.js";

export const OWNER_ONLY_TIER: Tier = "publish";

/**
 * Tools only for chats the owner is in: never for scheduled jobs or Telegram, so text an
 * unattended run reads cannot wipe notes or plant new jobs.
 */

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** `lists`: which notes it may touch. A project has only its own list. */
export function forgetTool(home: string, view: DataView = dataView("allow"), lists: NoteList[] = ["work", "owner"]): Tool {
  return {
    spec: {
      name: "forget",
      description: "Remove remembered notes that contain the given words, when the owner asks you to forget something or a note is wrong.",
      parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    },
    async run(args) {
      const needle = String(args.text ?? "").trim().toLowerCase();
      if (needle.length < 3) return fail("Give at least three letters of the note to forget.");
      const gone: string[] = [];
      for (const list of lists) {
        const matching = visibleNotes(home, view, list)
          .filter((note) => note.text.toLowerCase().includes(needle))
          .map((note) => note.line);
        if (!matching.length) continue;
        writeMemory(home, readMemory(home, list).split("\n").filter((l) => !matching.includes(l)).join("\n"), list);
        gone.push(...matching);
      }
      if (!gone.length) return ok("No remembered note contains that.");
      return ok(`Forgot ${gone.length === 1 ? "this note" : `${gone.length} notes`}:\n${gone.join("\n")}`);
    },
  };
}

const ACCESS_FOR_OWNER: Record<string, string> = {
  read: "read access (changes nothing)",
  ask: "ask access (edits, and asks you before unusual commands)",
  full: "full access (edits and runs commands without asking)",
};

function describeJobForOwner(args: Record<string, unknown>, access: string, sites: unknown[]): string {
  const when = args.every === "hook" ? "whenever something calls its webhook address" : `on its own (${String(args.every ?? "")})`;
  const web = [args.web_search === true ? "may search the web" : "", sites.includes("*") ? "may read any public web page" : sites.length ? `may read ${sites.map(String).join(", ")}` : ""].filter(Boolean);
  const reach = [ACCESS_FOR_OWNER[access], ...web, args.telegram === true ? "sends its answer to your phone" : ""].filter(Boolean).join("; ");
  return `The agent wants a job that runs ${when} with ${reach}: ${String(args.prompt ?? "").slice(0, 300)}`;
}

const COMMANDS_READ_ELSEWHERE = " Its commands can still read other folders on this machine, but not keys or Annex's own data.";

function describeTokenJob(creator: ScheduleCreator, repo: string | undefined, access: string): string {
  const where = repo === undefined ? "on your shared folder, which that token cannot open itself but whose contents it will see in the job's answers" : `in a copy of the project's repository "${repo}"`;
  return ` Asked by the token "${creator.by}": the job will run as that token, ${where}.${runsCommands(access) ? COMMANDS_READ_ELSEWHERE : ""}`;
}

export interface NamedSecret {
  name: string;
  use: string;
}

function describeSecretsForOwner(usable: NamedSecret[], named: string[], access: string): string {
  if (access === "read" || !usable.length) return "";
  const uses = (secrets: NamedSecret[]): string => secrets.map((secret) => secret.use).join("; ");
  const free = usable.filter((secret) => named.includes(secret.name));
  const asked = usable.filter((secret) => !named.includes(secret.name));
  return [...(free.length ? [` It uses these stored secrets WITHOUT asking you, each time it runs: ${uses(free)}.`] : []), ...(asked.length ? [` It asks you before each use of these stored secrets: ${uses(asked)}.`] : [])].join("");
}

const runsCommands = (access: string): boolean => access !== "read";

export function scheduleTools(scheduler: Scheduler, view: DataView = dataView("allow"), project?: string, creator?: ScheduleCreator, repoOfProject: (id: string | undefined) => string | undefined = () => undefined, secrets: () => NamedSecret[] = () => []): Tool[] {
  const inThisProject = (s: Schedule) => s.project === project;
  const mayManage = (s: Schedule) => creator === undefined || (s.by === creator.by && s.byToken !== undefined && s.byToken === creator.byToken);
  const add: Tool = {
    spec: {
      name: "schedule_job",
      description:
        'Set up a job that runs by itself and reports back, when the owner asks for something regularly ("every morning", "each Monday", "every 2 hours"). The owner approves every job before it is made. ' +
        'every: "daily" or "weekly" with time "HH:MM" (and day for weekly), "minutes" with minutes (15 or more), or "hook": runs only when something calls its webhook address (GitHub, Home Assistant, a script). ' +
        'access: "read" (default, changes nothing), "ask" (edits, asks the owner before unusual commands) or "full" (needs the owner\'s yes now). ' +
        "telegram: also send the answer to the owner's phone. " +
        'web_search: the job may search the web. sites: sites the job may read pages from, like ["bbc.co.uk", "*.github.com"], or ["*"] for any public site (needs the owner\'s yes). Without these the job cannot use the web.',
      parameters: {
        type: "object",
        properties: {
          name: { type: "string" },
          prompt: { type: "string", description: "What the job should do each time, written as a full request." },
          every: { type: "string", enum: ["daily", "weekly", "minutes", "hook"] },
          time: { type: "string" },
          day: { type: "string", description: "For weekly: a weekday name." },
          minutes: { type: "integer" },
          access: { type: "string", enum: ["read", "ask", "full"] },
          telegram: { type: "boolean" },
          web_search: { type: "boolean" },
          sites: { type: "array", items: { type: "string" } },
          ...(secrets().length ? { secrets: { type: "array", items: { type: "string" }, description: "Only with full access: names of stored secrets the job may use without asking each time. The owner sees them in the question. Any other secret is asked for at each use." } } : {}),
        },
        required: ["name", "prompt", "every"],
      },
    },
    async run(args, ctx) {
      const access = isAccess(args.access) ? args.access : "read";
      const sites = Array.isArray(args.sites) ? args.sites : [];
      const usable = secrets();
      const named = Array.isArray(args.secrets) ? args.secrets.map(String) : [];
      const unknown = named.filter((name) => !usable.some((secret) => secret.name === name));
      if (unknown.length) return fail(`No secret by that name may be used in this project's jobs: ${unknown.join(", ")}.`);
      if (named.length && access !== "full") return fail("Only a job with full access can use a secret without asking. Leave secrets out, or ask for full access.");
      if (!ctx.approve) return fail("Setting up a job needs the owner's yes, and nobody can answer.");
      if (!(await ctx.approve({ command: `schedule ${String(args.name ?? "")}`, reason: describeJobForOwner(args, access, sites) + describeSecretsForOwner(usable, named, access) + (creator ? describeTokenJob(creator, repoOfProject(project), access) : ""), ...(creator || named.length ? { tier: OWNER_ONLY_TIER } : {}) }))) {
        return fail("The owner did not approve this job. Ask what they want it to do, how often, and what it may reach.");
      }
      const web = args.web_search === true || sites.length ? { search: args.web_search === true, sites } : undefined;
      const day = typeof args.day === "string" ? DAYS.indexOf(args.day.trim().toLowerCase()) : typeof args.day === "number" ? args.day : undefined;
      try {
        const s = scheduler.add({ ...args, data: view.level === "allow" ? undefined : view.level, providers: view.providers, web, access, day: day === -1 ? undefined : day, minutes: typeof args.minutes === "string" ? Number(args.minutes) : args.minutes, project, by: creator?.by, byToken: creator?.byToken, secrets: named });
        if (s.every === "hook") return ok(`Made "${s.name}" (id ${s.id}, ${s.access} access). It runs when something sends a POST to /api/hooks/${s.id}/<secret> on this server; the owner sees the full address under Jobs. Do not repeat the secret in chat.`);
        return ok(`Scheduled "${s.name}" (id ${s.id}, ${s.access} access). First run: ${new Date(s.next).toLocaleString()}.`);
      } catch (e) {
        return fail(e instanceof ScheduleError ? e.message : String(e));
      }
    },
  };
  const list: Tool = {
    spec: { name: "list_jobs", description: "List the scheduled jobs, with their ids and next run.", parameters: { type: "object", properties: {} } },
    async run() {
      const all = scheduler.list().filter((s) => view.sees(s.data, s.providers) && inThisProject(s) && mayManage(s));
      if (!all.length) return ok("No scheduled jobs.");
      return ok(
        all
          .map((s) => {
            const when = s.every === "hook" ? "when its webhook is called" : s.every === "minutes" ? `every ${s.minutes} min` : s.every === "weekly" ? `${DAYS[s.day ?? 0]![0]!.toUpperCase()}${DAYS[s.day ?? 0]!.slice(1)} at ${s.time}` : `daily at ${s.time}`;
            const web = s.web ? `, web: ${[s.web.search ? "search" : "", s.web.sites.length ? `reads ${s.web.sites.join(" ")}` : ""].filter(Boolean).join(", ")}` : "";
            const secretsUsed = s.secrets?.length ? `, uses without asking: ${s.secrets.join(", ")}` : "";
            return `${s.id}  ${s.name}  (${when}, ${s.access ?? "read"} access${web}${secretsUsed}) ${s.every === "hook" ? "" : `next ${new Date(s.next).toLocaleString()}`}${s.lastError ? `; last run failed: ${s.lastError}` : ""}`;
          })
          .join("\n"),
      );
    },
  };
  const cancel: Tool = {
    spec: { name: "cancel_job", description: "Delete a scheduled job by its id (from list_jobs), when the owner asks.", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
    async run(args) {
      const id = String(args.id ?? "");
      if (!scheduler.list().some((s) => s.id === id && inThisProject(s) && mayManage(s))) return fail("No such job.");
      try {
        scheduler.remove(id);
        return ok("Deleted.");
      } catch (e) {
        return fail(e instanceof Error ? e.message : String(e));
      }
    },
  };
  return [add, list, cancel];
}
