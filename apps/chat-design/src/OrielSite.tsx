import { GLOBAL, PERSONAL } from "./brand";
import { DOCS, GITHUB, INSTALL_COMMANDS } from "./links";
import { PersonalMark } from "./parts";
import { Btn, BtnTo, Commands, Footer, H1, H2, Nav, PageFrame, Pill, Reveal, Section, Split, Status, useShot, Words } from "./site-parts";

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
      <figcaption className="border-b border-line px-5 py-3 text-caption text-muted">Terminal</figcaption>
      {/* The whole run is always in the page; the lines only fade in one after another. */}
      <div className="p-5 font-mono text-small leading-[1.75]">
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

const sides: [string, string, string[]][] = [
  ["Chat", "Everyday jobs, from a question to changing your files.", ["Changes the files you share with it, and copies folders under 200 MB first", "Runs commands, and reaches your other machines over SSH", "Searches the web and your old chats", "Remembers what matters, and learns skills you can read"]],
  ["Code", "Work on a project, in a copy of it.", ["Uses your own models, or your Claude or ChatGPT sign-in", "Looks for the same mistake in your other files", "Runs your tests, and shows which ones really passed", "Pushes and opens pull requests when you ask", "Changes your files only when you apply the work"]],
];

/* Word for word what the core says beside Apply (packages/core/src/proof.ts). */
const proofs: [string, string, string[]][] = [
  ["Proven", "Applies straight away", ["Checked: npm test passed on exactly these files."]],
  ["Not proven", "Asks you first", ["Not checked: no test or check has run on these files as they are now."]],
  ["Worth a look", "Asks you first", ["Checked: npm test passed on exactly these files.", "Look at these yourself: it changed what the checks test (test/retry.test.js)."]],
];

const tiers: [string, string][] = [
  ["Read only", "Looks and plans. Nothing changes."],
  ["Allow", "Makes changes, and asks you before commands that matter. New chats start here."],
  ["Auto", "Carries on alone until the work is done. A model checks each command that reaches further against what you asked for."],
];

const ways: [string, string][] = [
  ["Web app", "Chat, Code, tasks, files and settings, on your computer or in your phone's browser."],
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
  const shot = useShot();
  return (
    <PageFrame>
      <Nav
        home="personal-site"
        mark={<PersonalMark className="size-6" />}
        name={PERSONAL}
        links={[["Proof", "proof"], ["How it works", "how"], ["Control", "control"], ["Models", "models"], ["Status", "status"], ["Docs", DOCS]]}
        cta={<BtnTo primary page="personal-site" section="install">Install</BtnTo>}
      />

      <section className="mx-auto grid max-w-[76rem] items-center gap-x-14 gap-y-12 px-6 py-14 sm:px-11 md:py-20 lg:grid-cols-[1fr_1.1fr]">
        <div>
          <Pill tone="accent">In development, open source</Pill>
          <div className="mt-5"><H1><Words text="Your own AI agent, on your own machines." /></H1></div>
          <p className="mt-6 max-w-lg text-lg leading-relaxed text-muted">
            Ask it something or hand it a job. {PERSONAL} picks one of your models for the work, asks before the steps that matter, and shows you what was really tested before code reaches your project.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <BtnTo primary page="personal-site" section="install">Install {PERSONAL}</BtnTo>
            <Btn href={GITHUB}>Read the source</Btn>
          </div>
          <p className="mt-6 text-small text-muted">Free and open source. There is nothing to pay us for.</p>
        </div>
        <TerminalDemo />
      </section>

      <Section label="The web app" tint>
        <figure>
          <Reveal><picture>
            <source media="(max-width: 700px) and (prefers-color-scheme: light)" srcSet={shot("oriel-chat-phone-light")} width="780" height="1400" />
            <source media="(max-width: 700px)" srcSet={shot("oriel-chat-phone-dark")} width="780" height="1400" />
            <source media="(prefers-color-scheme: light)" srcSet={shot("oriel-chat-light")} />
            <img src={shot("oriel-chat-dark")} width="2240" height="1300" alt={`${PERSONAL}'s web app. A question about a retry bug, the file it read, and its answer with a suggested fix.`} className="h-auto w-full rounded-ui-lg border border-line" />
          </picture></Reveal>
          <figcaption className="mt-4 text-small text-muted">The web app, with an example chat. The same chats open in the terminal and the desktop app.</figcaption>
        </figure>
      </Section>

      <Section id="proof">
          <H2>“Done” is not proof</H2>
          <p className="mt-5 max-w-2xl text-lead leading-relaxed text-muted">An AI can say its code works when nothing was tested. {PERSONAL} records which check ran and on exactly which files, and shows you before the work reaches your project. If a file changes after the check, the proof is gone.</p>
          <ul className="mt-10 grid gap-3 lg:grid-cols-3">
            {proofs.map(([title, then, lines]) => (
              <li key={title} className="flex flex-col rounded-ui-lg bg-panel p-6">
                <h3 className="font-head text-2xl font-semibold tracking-tight">{title}</h3>
                <div className="mt-4 grow space-y-3 font-mono text-small leading-relaxed text-muted">{lines.map((line) => <p key={line} className="break-words">{line}</p>)}</div>
                <p className="mt-6 font-semibold text-accent-text">{then}</p>
              </li>
            ))}
          </ul>
          <p className="mt-6 max-w-2xl leading-relaxed text-muted">It is on from the start, with any model, for chats that work on a git repository. What was checked is written into the merge too. Passing tests only show what the tests cover, so the changes are there to read as well.</p>
      </Section>

      <Section id="sides" tint>
          <H2>Chat for the day, Code for the project</H2>
          <ul className="mt-10 grid gap-3 lg:grid-cols-2">
            {sides.map(([title, text, points]) => (
              <li key={title} className="rounded-ui-lg bg-raised p-6">
                <h3 className="font-head text-2xl font-semibold tracking-tight">{title}</h3>
                <p className="mt-3 leading-relaxed text-muted">{text}</p>
                <ul className="mt-5 space-y-2">{points.map((point) => <li key={point} className="leading-relaxed">{point}</li>)}</ul>
              </li>
            ))}
          </ul>
          <p className="mt-6 max-w-2xl leading-relaxed text-muted">Both share one memory, one set of skills and one set of settings. Give the agent a name, a picture and a logo of your own, and carry on from your phone.</p>
      </Section>

      <Section id="how">
          <H2>What happens to a request</H2>
          <ol className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {relay.map(([who, verb, text], i) => (
              <li key={who} className={`relay relative rounded-ui-lg p-6 ${i === 3 ? "bg-accent-strong text-accent-ink" : "bg-panel"}`}>
                <p className={`text-small ${i === 3 ? "" : "text-muted"}`}>{who}</p>
                <h3 className="mt-1 font-head text-2xl font-semibold tracking-tight">{verb}</h3>
                <p className={`mt-3 text-ui leading-relaxed ${i === 3 ? "" : "text-muted"}`}>{text}</p>
              </li>
            ))}
          </ol>
          <p className="mt-6 max-w-2xl leading-relaxed text-muted">Every step is kept on the task's timeline, with the model that took it. One model can fill more than one role, so {PERSONAL} works with a single model too.</p>
      </Section>

      <Split id="control" title="You set how far it goes" intro="One button beside the message box, for each chat. Watch it closely, or leave it to work." tint>
        <dl className="rows">
          {tiers.map(([t, d], i) => (
            <div key={t} className="grid gap-x-6 gap-y-1 py-5 sm:grid-cols-[11rem_minmax(0,1fr)]">
              <dt className="flex items-center gap-3 font-semibold">
                <span aria-hidden="true" className="flex gap-1">{tiers.map((_, k) => <span key={k} className={`size-2 rounded-full ${k <= i ? "bg-accent" : "bg-line"}`} />)}</span>
                {t}
              </dt>
              <dd className="leading-relaxed text-muted">{d}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-6 max-w-xl leading-relaxed text-muted">Even in Auto it waits for your yes before some things that can't be undone, such as a forced push or deleting a repository. The check is made by a model and can be wrong.</p>
      </Split>

      <Split id="models" title="Your models, one file" intro="Local servers, API keys, and your own Claude or ChatGPT sign-in, through their official apps. Mark a project local-only and its work never goes to a cloud model.">
        <Commands title="config.yaml" code={config} />
        <h3 className="mt-12 text-lead font-semibold">Ways to use it</h3>
        <dl className="rows mt-4">
          {ways.map(([t, d]) => (
            <div key={t} className="grid gap-x-6 gap-y-1 py-4 sm:grid-cols-[11rem_minmax(0,1fr)]"><dt className="font-semibold">{t}</dt><dd className="leading-relaxed text-muted">{d}</dd></div>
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
          <Commands title="1. Get it and build it" code={INSTALL_COMMANDS} />
          <Commands title="2. Add your models and a project folder to config.yaml, then start it" code={"npm start"} />
          <Commands title="3. In a second terminal, in the same folder" code={"npm link -w @agent-platform/cli\nannex open"} />
        </div>
        <p className="mt-6 leading-relaxed text-muted">
          <code className="font-mono text-ui text-fg">annex open</code> signs you in and opens the web app. To run it in Docker or start it on login, see <a href={`${DOCS}/SERVICE.md`} target="_blank" rel="noopener noreferrer" className="text-accent-text underline underline-offset-4">running it as a service</a>.
        </p>
      </Split>

      <Split id="status" title="Where it is now" intro="It is used every day, and still changes fast. Expect breaking changes before 1.0, and keep it away from data you can't afford to lose.">
        <Status
          works={["Chat, Code, tasks and coding jobs with review", "Read only, Allow and Auto in every chat", "Everything a chat starts with, shown in Settings", "Proof of what was tested, before you apply a chat's changes", "A name, picture and logo of your own", "Jobs on a schedule, with memory and skills you approve", "Following training runs, CI and model servers", "GitHub pull requests, checks and review comments", "Linux, macOS, Windows and Docker"]}
          notYet={["A desktop download, ready to open", "The oriel command", "A phone app in the app stores", "Email and calendar"]}
        />
      </Split>

      <Section tint>
        <div className="grid items-end gap-8 md:grid-cols-[1.4fr_auto]">
          <div>
            <H2>Need more than your own machine?</H2>
            <p className="mt-4 max-w-xl leading-relaxed text-muted">{GLOBAL} is our shared network, where members' models work on each other's projects. {PERSONAL} works fine without it. If you want, one command links the two, so {PERSONAL} can start fixes for your projects that were made there.</p>
          </div>
          <div className="flex flex-wrap gap-3"><BtnTo page="annex-site">See {GLOBAL}</BtnTo></div>
        </div>
      </Section>
      <Footer />
    </PageFrame>
  );
}
