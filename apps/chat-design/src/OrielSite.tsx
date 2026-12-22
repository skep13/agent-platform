import { GLOBAL, PERSONAL } from "./brand";
import { DOCS, GITHUB } from "./links";
import { PersonalMark } from "./parts";
import { Btn, BtnTo, Commands, Footer, H1, H2, Nav, PageFrame, Pill, Reveal, Split, Status, Words } from "./site-parts";

/*
 * Oriel's page. The terminal shows what `annex start --watch` really prints (packages/cli), and the
 * picture is the web app itself (sites/public/assets/shots). The command keeps the name annex until the
 * code is renamed (docs/DECISIONS.md), so the page says so instead of showing one that doesn't exist.
 */

const typed = 'annex start "Why does the retry never back off?" --watch';
const printed: [string, string, string?][] = [
  ["14:12:26", "Routed to answer"],
  ["14:12:26", "Worker home/qwen4"],
  ["14:12:41", "Draft 1 from home/qwen4"],
  ["", "The delay is reset on every attempt, so it never grows.", "text-fg"],
  ["14:12:42", "Overseer home/gemma-4"],
  ["14:12:50", "home/gemma-4 approved the draft"],
  ["14:12:50", "Finished, waiting for your approval", "text-accent-text"],
];

/** Types the command, prints the steps once, then stays put. */
function TerminalDemo() {
  return (
    <figure className="min-w-0 rounded-ui-lg border border-line bg-panel">
      <figcaption className="border-b border-line px-4 py-2.5 text-caption text-muted">Terminal</figcaption>
      {/* The whole run is always in the page; the lines only fade in one after another. */}
      <div className="p-4 font-mono text-small leading-[1.75]">
        <p><span className="text-accent-text">$ </span>{typed}</p>
        <ol className="mt-3">
          {printed.map(([time, line, tone], i) => (
            <li key={i} style={{ animationDelay: `calc(var(--m) * ${600 + i * 420}ms)` }} className={`grid animate-fade-in grid-cols-[5.5rem_minmax(0,1fr)] ${tone ?? "text-muted"}`}><span>{time}</span><span>{line}</span></li>
          ))}
        </ol>
      </div>
    </figure>
  );
}

const relay: [string, string, string][] = [
  ["Router", "Sorts it", "A small model decides whether this is a question, code, research or operations."],
  ["Worker", "Does it", "The best-scoring model you have online for that kind of work takes it."],
  ["Overseer", "Checks it", "It reviews the answer or the diff, and can send it back once."],
  ["You", "Decide", "Approve it, ask for a change or throw it away. Your project stays as it was until you apply the work."],
];

const tiers: [string, string][] = [
  ["Read only", "Reads the files in its folder. Changes nothing."],
  ["Edit", "Also edits, in its own copy of your repository."],
  ["Commands", "Also runs commands on your allowed list, such as your tests."],
  ["Ask first", "Asks you about any other command, one at a time."],
];

const ways: [string, string][] = [
  ["Web app", "Chat, tasks, files and settings. Installs on your phone for approvals."],
  ["Terminal", "Every job from the command line, and an interactive chat in the current folder."],
  ["Desktop", "A Mac, Windows and Linux app. You build it from source for now."],
  ["Telegram and Discord", "Ask, approve and get results from a chat app you already use."],
  ["HTTP API", "The same API the apps use, with tokens you can name and revoke."],
];

const config = `providers:
  - id: home                 # Ollama, LM Studio, llama.cpp, vLLM
    baseUrl: http://127.0.0.1:11434/v1
  - id: claude               # an API key, read from the environment
    kind: anthropic
    apiKeyEnv: ANTHROPIC_API_KEY

models:
  home/qwen4: { roles: [worker, overseer], score: 0.9 }

tasks:
  workspace: ~/code/my-project`;

export function PersonalSite() {
  return (
    <PageFrame>
      <Nav
        home="personal-site"
        mark={<PersonalMark className="size-6" />}
        name={PERSONAL}
        links={[["How it works", "how"], ["Control", "control"], ["Models", "models"], ["Status", "status"], ["Docs", DOCS]]}
        cta={<BtnTo primary page="personal-site" section="install">Install</BtnTo>}
      />

      <section className="mx-auto grid max-w-6xl items-center gap-x-14 gap-y-12 px-5 py-14 sm:px-6 md:py-20 lg:grid-cols-[1fr_1.1fr]">
        <div>
          <Pill tone="accent">In development, open source</Pill>
          <div className="mt-5"><H1><Words text="Your own AI agent, on your own machines." /></H1></div>
          <p className="mt-6 max-w-lg text-lg leading-relaxed text-muted">
            Ask it something or hand it a job. {PERSONAL} picks one of your models to do the work and another to check it, then waits for your yes.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <BtnTo primary page="personal-site" section="install">Install {PERSONAL}</BtnTo>
            <Btn href={GITHUB}>Read the source</Btn>
          </div>
        </div>
        <TerminalDemo />
      </section>

      <section aria-label="The web app" className="border-t border-line bg-panel">
        <figure className="mx-auto max-w-6xl px-5 py-12 sm:px-6 md:py-16">
          <Reveal><picture>
            <source media="(max-width: 700px) and (prefers-color-scheme: light)" srcSet="../assets/shots/oriel-chat-phone-light.webp" width="780" height="1400" />
            <source media="(max-width: 700px)" srcSet="../assets/shots/oriel-chat-phone-dark.webp" width="780" height="1400" />
            <source media="(prefers-color-scheme: light)" srcSet="../assets/shots/oriel-chat-light.webp" />
            <img src="../assets/shots/oriel-chat-dark.webp" width="2240" height="1300" alt={`${PERSONAL}'s web app. A question about a retry bug, the file it read, and its answer with a suggested fix.`} className="h-auto w-full rounded-ui-lg border border-line" />
          </picture></Reveal>
          <figcaption className="mt-4 text-small text-muted">The web app, with an example chat. The same chats open in the terminal and the desktop app.</figcaption>
        </figure>
      </section>

      <section id="how" className="scroll-mt-16 border-t border-line">
        <div className="mx-auto max-w-6xl px-5 py-16 sm:px-6 md:py-24">
          <H2>What happens to a request</H2>
          <ol className="mt-10 grid border-line max-lg:border-t lg:grid-cols-4 lg:gap-3">
            {relay.map(([who, verb, text], i) => (
              <li key={who} className={`relay relative p-5 max-lg:border-x max-lg:border-b lg:rounded-ui lg:border ${i === 3 ? "border-accent-strong bg-accent-strong text-accent-ink" : "border-line"}`}>
                <p className={`text-small ${i === 3 ? "" : "text-muted"}`}>{who}</p>
                <h3 className="mt-1 font-head text-2xl font-semibold tracking-tight">{verb}</h3>
                <p className={`mt-3 text-ui leading-relaxed ${i === 3 ? "" : "text-muted"}`}>{text}</p>
              </li>
            ))}
          </ol>
          <p className="mt-6 max-w-2xl leading-relaxed text-muted">Every step is kept on the task's timeline, with the model that took it. One model can fill more than one role, so {PERSONAL} works with a single model too.</p>
        </div>
      </section>

      <Split id="control" title="You set how far it goes" intro="Each level adds to the one before. Going online or publishing, such as pushing a branch, is asked about every time." tint>
        <dl className="border-t border-line">
          {tiers.map(([t, d], i) => (
            <div key={t} className="grid gap-x-6 gap-y-1 border-b border-line py-5 sm:grid-cols-[11rem_minmax(0,1fr)]">
              <dt className="flex items-center gap-3 font-semibold">
                <span aria-hidden="true" className="flex gap-1">{tiers.map((_, k) => <span key={k} className={`size-2 ${k <= i ? "bg-accent" : "bg-line"}`} />)}</span>
                {t}
              </dt>
              <dd className="leading-relaxed text-muted">{d}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-6 max-w-xl leading-relaxed text-muted">Jobs that run while you are away use a sandbox on Linux and macOS. Where there is no sandbox, their commands are refused.</p>
      </Split>

      <Split id="models" title="Your models, one file" intro="Local servers, API keys, and your own Claude Code or Codex sign-in for coding. Mark a project local-only and its work never goes to a cloud model.">
        <Commands title="config.yaml" code={config} />
        <h3 className="mt-12 text-lead font-semibold">Ways to use it</h3>
        <dl className="mt-3 border-t border-line">
          {ways.map(([t, d]) => (
            <div key={t} className="grid gap-x-6 gap-y-1 border-b border-line py-4 sm:grid-cols-[11rem_minmax(0,1fr)]"><dt className="font-semibold">{t}</dt><dd className="leading-relaxed text-muted">{d}</dd></div>
          ))}
        </dl>
      </Split>

      <Split
        id="install"
        title="Install it"
        intro={<>You need git, Node 22 or newer, and a model server. The command is still called <code className="font-mono text-ui text-fg">annex</code>, {PERSONAL}'s earlier name, and will change later.</>}
        tint
      >
        <div className="space-y-6">
          <Commands title="1. Get it and build it" code={"git clone https://github.com/skep13/agent-platform\ncd agent-platform\nnpm install\nnpm run build\ncp config.example.yaml config.yaml"} />
          <Commands title="2. Add your models and a project folder to config.yaml, then start it" code={"npm start"} />
          <Commands title="3. In a second terminal, in the same folder" code={"npm link -w @agent-platform/cli\nannex open"} />
        </div>
        <p className="mt-6 leading-relaxed text-muted">
          <code className="font-mono text-ui text-fg">annex open</code> signs you in and opens the web app. To run it in Docker or start it on login, see <a href={`${DOCS}/SERVICE.md`} target="_blank" rel="noopener noreferrer" className="text-accent-text underline underline-offset-4">running it as a service</a>.
        </p>
      </Split>

      <Split id="status" title="Where it is now" intro="It is used every day, and still changes fast. Expect breaking changes before 1.0, and keep it away from data you can't afford to lose.">
        <Status
          works={["Chat, tasks and coding jobs with review", "Jobs on a schedule, with memory and skills you approve", "Following training runs, CI and model servers", "GitHub pull requests, checks and review comments", "Annex's sandbox, tools and desktop from a chat", "Linux, macOS, Windows and Docker"]}
          notYet={["A desktop download, ready to open", "The oriel command", "A phone app in the app stores", "Email and calendar"]}
        />
      </Split>

      <section className="border-t border-line bg-panel">
        <div className="mx-auto grid max-w-6xl items-end gap-8 px-5 py-16 sm:px-6 md:grid-cols-[1.4fr_auto] md:py-20">
          <div>
            <H2>Need more than your own machine?</H2>
            <p className="mt-4 max-w-xl leading-relaxed text-muted">{GLOBAL} is our shared network, where members' models work on each other's projects. Link it, and {PERSONAL} can also try code in a clean sandbox, use tools members made, and open pages on a shared desktop. It asks before it sends anything, and works fine without it.</p>
          </div>
          <div className="flex flex-wrap gap-3"><BtnTo page="annex-site">See {GLOBAL}</BtnTo></div>
        </div>
      </section>
      <Footer />
    </PageFrame>
  );
}
