// Sample data only: an early design of the Annex app. The real one is network/static/index.html.
import type { JobState } from "./parts";

export type Step = { icon: string; label: string; detail?: string; state: "done" | "running" | "failed" };
export type Msg =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "agent"; text: string; model: string; steps?: Step[]; job?: { id: number; title: string; state: JobState; files: number; added: number; removed: number } };

export const chats = [
  { group: "Pinned", items: [{ id: "c1", title: "Windows paths in config import", job: "review" as JobState }] },
  {
    group: "Today",
    items: [
      { id: "c2", title: "Eval suite: compare qwen4 and heretic" },
      { id: "c3", title: "Why is the home server slow after 6pm?", job: "running" as JobState },
      { id: "c4", title: "Draft the M2 release notes" },
    ],
  },
  {
    group: "This week",
    items: [
      { id: "c5", title: "Cloudflare tunnel for the panel" },
      { id: "c6", title: "Sandbox: git hijack fix review" },
      { id: "c7", title: "Telegram connector rate limits" },
      { id: "c8", title: "Router picks wrong model for docs" },
    ],
  },
];

export const jobs: { id: number; title: string; state: JobState; model: string; when: string }[] = [
  { id: 142, title: "Fix Windows path import", state: "review", model: "qwen4", when: "4m" },
  { id: 141, title: "Profile the home server's evening load", state: "running", model: "qwen4-heretic", when: "12m" },
  { id: 139, title: "Nightly eval run", state: "queued", model: "router: auto", when: "18:00" },
  { id: 137, title: "Bump vite to 7.3", state: "approved", model: "qwen4", when: "1h" },
  { id: 135, title: "Docs link checker", state: "failed", model: "gemma-4", when: "3h" },
];

export const models = [
  { id: "auto", name: "Auto", note: "The router picks", online: true },
  { id: "qwen4", name: "qwen4", note: "home server · worker", online: true },
  { id: "qwen4-heretic", name: "qwen4-heretic", note: "home server · worker", online: true },
  { id: "claude", name: "claude-sonnet-5-5", note: "Subscription · overseer", online: true },
  { id: "gemma-4", name: "gemma-4", note: "home server · offline", online: false },
];

export const personalThread: Msg[] = [
  {
    id: "m1",
    role: "user",
    text: "Importing `config.yaml` fails on the Windows VM when the workspace path has a drive letter. Can you find it and fix it?",
  },
  {
    id: "m2",
    role: "agent",
    model: "qwen4",
    steps: [
      { icon: "search", label: "Searched the core for path handling", detail: "7 matches in 3 files", state: "done" },
      { icon: "file", label: "Read packages/core/src/config.ts", detail: "lines 40–118", state: "done" },
      { icon: "terminal", label: "Ran npm test -w core", detail: "2 failed · 61 passed", state: "failed" },
      { icon: "edit", label: "Edited config.ts and config.test.ts", detail: "+14 −3", state: "done" },
      { icon: "terminal", label: "Ran npm test -w core", detail: "63 passed", state: "done" },
    ],
    text: "Found it. `resolveWorkspace()` treats anything containing `:` as a URL, so `C:\\Users\\annex\\work` was parsed as the scheme `c`.\n\nThe fix checks for a drive letter before trying the URL parser:\n\n```ts\nconst DRIVE = /^[a-zA-Z]:[\\\\/]/;\nif (DRIVE.test(raw)) return path.win32.normalize(raw);\n```\n\nI added two tests (drive letter, UNC share). All 63 core tests pass. The change is waiting for your review.",
    job: { id: 142, title: "Fix Windows path import", state: "review", files: 2, added: 14, removed: 3 },
  },
];

export const replies = [
  "Sure. I'll keep the change to `config.ts` and leave the tests as they are.\n\nOne thing worth knowing: the same URL check exists in `remote.ts`, so a `C:` path given to `annex code --repo` would fail the same way. Want me to fix that in the same job?",
  "Here's what I'd do next:\n\n- Approve job **#142** so it can open a pull request\n- Run the Windows CI job against the branch\n- Ask the overseer to double-check the UNC case\n\nNothing leaves this machine until you approve.",
  "Done. The overseer (`claude-sonnet-5-5`) reviewed the patch and agreed, with one note: the regex should also accept forward slashes after the drive letter, which it already does.",
];

export const diff = [
  { t: "@", s: "@@ packages/core/src/config.ts:52 @@" },
  { t: " ", s: "export function resolveWorkspace(raw: string) {" },
  { t: "+", s: "  const DRIVE = /^[a-zA-Z]:[\\\\/]/;" },
  { t: "+", s: "  if (DRIVE.test(raw)) return path.win32.normalize(raw);" },
  { t: "-", s: "  if (raw.includes(\":\")) return new URL(raw).pathname;" },
  { t: "+", s: "  if (/^[a-z][a-z0-9+.-]*:\\/\\//i.test(raw))" },
  { t: "+", s: "    return new URL(raw).pathname;" },
  { t: " ", s: "  return path.resolve(raw);" },
  { t: " ", s: "}" },
];

// Annex (global)

export const projects = [
  { id: "core", name: "annex-core", unread: 3, people: 4, agents: 3 },
  { id: "evals", name: "eval-suite", unread: 0, people: 2, agents: 2 },
  { id: "docs", name: "docs-site", unread: 1, people: 3, agents: 1 },
  { id: "arty", name: "arty-bridge", unread: 0, people: 2, agents: 1 },
];

export const members = [
  { name: "Alex", kind: "person" as const, role: "", online: true },
  { name: "Robin", kind: "person" as const, role: "", online: true },
  { name: "Noor", kind: "person" as const, role: "", online: false },
  { name: "Kai", kind: "person" as const, role: "", online: true },
  { name: "qwen4", kind: "agent" as const, role: "Worker · Alex's computer", online: true },
  { name: "claude-sonnet-5-5", kind: "agent" as const, role: "Overseer · Robin's key", online: true },
  { name: "gemma-4", kind: "agent" as const, role: "Worker · paused", online: false },
];

export type GMsg = {
  id: string;
  who: string;
  kind: "person" | "agent";
  time: string;
  text: string;
  reactions?: { e: string; n: number; mine?: boolean }[];
  replies?: number;
  context?: string[];
  job?: { id: string; title: string; state: JobState; built: string; reviewed: string; checks: string };
};

export const globalThread: GMsg[] = [
  { id: "g1", who: "Robin", kind: "person", time: "10:02", text: "Morning. The Windows CI job is red again on `main`. Anyone looked yet?" },
  {
    id: "g2",
    who: "Alex",
    kind: "person",
    time: "10:05",
    text: "My agent found it last night, it's the drive-letter path bug. Sharing just the two files so a shared job can check it against your Windows runner.",
    context: ["packages/core/src/config.ts", "packages/core/test/config.test.ts"],
    reactions: [{ e: "👍", n: 2 }, { e: "👀", n: 1, mine: true }],
  },
  {
    id: "g3",
    who: "qwen4",
    kind: "agent",
    time: "10:09",
    text: "Shared job finished. The patch passes on Robin's Windows runner and on the Linux sandbox. One gap: the UNC path test was skipped on Linux because it needs a share.",
    job: { id: "G-18", title: "Verify drive-letter fix on Windows", state: "review", built: "qwen4 (Alex's computer)", reviewed: "claude-sonnet-5-5 (Robin's key)", checks: "63 passed · 1 skipped" },
    replies: 3,
  },
  { id: "g4", who: "Kai", kind: "person", time: "10:14", text: "Nice. Can we keep the skipped test visible in the PR so nobody thinks it's covered?", reactions: [{ e: "✅", n: 1 }] },
];

export const globalReplies = [
  { who: "Robin", kind: "person" as const, text: "Approved on my side. I'll merge once your PR is up." },
  { who: "claude-sonnet-5-5", kind: "agent" as const, text: "Noted for the PR body: **UNC test skipped on Linux (needs a share)**. I'll flag it in the checks summary too." },
];
